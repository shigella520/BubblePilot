-- Phase 1: Normalize legacy workflow generation policy, webSearch alias,
-- and legacy mustache template keys / outputVariable onto unified context.* paths.

CREATE OR REPLACE FUNCTION pg_temp.bp_rewrite_template(
  tpl TEXT,
  var_map JSONB
) RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  result TEXT := tpl;
  rec RECORD;
BEGIN
  IF result IS NULL OR position('{{' IN result) = 0 THEN
    RETURN result;
  END IF;

  result := regexp_replace(result, '\{\{\s*event\.type\s*\}\}', '{{context.event.type}}', 'g');
  result := regexp_replace(result, '\{\{\s*message\.text\s*\}\}', '{{context.event.message.text}}', 'g');
  result := regexp_replace(result, '\{\{\s*message\.senderId\s*\}\}', '{{context.event.message.senderId}}', 'g');
  result := regexp_replace(result, '\{\{\s*message\.providerMessageId\s*\}\}', '{{context.event.message.providerMessageId}}', 'g');
  result := regexp_replace(result, '\{\{\s*message\.contentType\s*\}\}', '{{context.event.message.contentType}}', 'g');
  result := regexp_replace(result, '\{\{\s*message\.linkPreviewStatus\s*\}\}', '{{context.event.message.linkPreview.status}}', 'g');
  result := regexp_replace(result, '\{\{\s*message\.linkPreviewUrl\s*\}\}', '{{context.event.message.linkPreview.primary.url}}', 'g');
  result := regexp_replace(result, '\{\{\s*message\.linkPreviewTitle\s*\}\}', '{{context.event.message.linkPreview.primary.title}}', 'g');
  result := regexp_replace(result, '\{\{\s*message\.linkPreviewSummary\s*\}\}', '{{context.event.message.linkPreview.primary.summary}}', 'g');
  result := regexp_replace(result, '\{\{\s*chat\.providerChatId\s*\}\}', '{{context.event.chat.providerChatId}}', 'g');

  FOR rec IN SELECT key, value FROM jsonb_each_text(var_map) LOOP
    result := regexp_replace(
      result,
      '\{\{\s*(?:context\.)?variables\.' || regexp_replace(rec.key, '([.^$*+?()[\]{}|\\])', '\\\1', 'g') || '\s*\}\}',
      '{{context.outputs.' || rec.value || '.text}}',
      'g'
    );
  END LOOP;

  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.bp_migrate_workflow_definition(def JSONB)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  var_map JSONB := '{}'::jsonb;
  new_nodes JSONB := '[]'::jsonb;
  node JSONB;
  cfg JSONB;
  inputs JSONB;
  new_inputs JSONB;
  in_rec RECORD;
  var_name TEXT;
  target_chars INTEGER;
  max_tokens INTEGER;
  ref_path TEXT;
  ref_var TEXT;
  mapped_node TEXT;
BEGIN
  IF def IS NULL OR jsonb_typeof(def->'nodes') <> 'array' THEN
    RETURN def;
  END IF;

  -- First pass: build outputVariable -> ai-chat node id map.
  FOR node IN SELECT value FROM jsonb_array_elements(def->'nodes') LOOP
    IF node->>'type' = 'ai-chat' THEN
      var_name := COALESCE(NULLIF(node->'config'->>'outputVariable', ''), 'aiReply');
      var_map := jsonb_set(var_map, ARRAY[var_name], to_jsonb(node->>'id'), true);
    END IF;
  END LOOP;

  -- Second pass: normalize each node.
  FOR node IN SELECT value FROM jsonb_array_elements(def->'nodes') LOOP
    cfg := COALESCE(node->'config', '{}'::jsonb);

    IF node->>'type' = 'ai-chat' THEN
      IF NOT (cfg ? 'targetOutputCharacters') THEN
        target_chars := LEAST(GREATEST(COALESCE((cfg->>'maxOutputCharacters')::int, 2000), 1), 4000);
        cfg := jsonb_set(cfg, '{targetOutputCharacters}', to_jsonb(target_chars), true);
        IF NOT (cfg ? 'maxOutputTokens') THEN
          cfg := jsonb_set(cfg, '{maxOutputTokens}', to_jsonb(1024), true);
        END IF;
      ELSE
        IF NOT (cfg ? 'maxOutputTokens') THEN
          max_tokens := 8192;
          cfg := jsonb_set(cfg, '{maxOutputTokens}', to_jsonb(max_tokens), true);
        END IF;
      END IF;
      cfg := cfg - 'maxOutputCharacters';

      IF cfg->>'webSearch' = 'required' THEN
        cfg := jsonb_set(cfg, '{webSearch}', '"auto"'::jsonb, true);
      END IF;

      IF cfg ? 'systemPrompt' AND jsonb_typeof(cfg->'systemPrompt') = 'string' THEN
        cfg := jsonb_set(
          cfg,
          '{systemPrompt}',
          to_jsonb(pg_temp.bp_rewrite_template(cfg->>'systemPrompt', var_map)),
          true
        );
      END IF;
      IF cfg ? 'promptTemplate' AND jsonb_typeof(cfg->'promptTemplate') = 'string' THEN
        cfg := jsonb_set(
          cfg,
          '{promptTemplate}',
          to_jsonb(pg_temp.bp_rewrite_template(cfg->>'promptTemplate', var_map)),
          true
        );
      END IF;

      cfg := cfg - 'outputVariable';
    ELSIF node->>'type' = 'reply' THEN
      IF cfg ? 'text' AND jsonb_typeof(cfg->'text') = 'string' THEN
        cfg := jsonb_set(
          cfg,
          '{text}',
          to_jsonb(pg_temp.bp_rewrite_template(cfg->>'text', var_map)),
          true
        );
      END IF;
    ELSIF node->>'type' = 'render-text' THEN
      IF cfg ? 'template' AND jsonb_typeof(cfg->'template') = 'string' THEN
        cfg := jsonb_set(
          cfg,
          '{template}',
          to_jsonb(pg_temp.bp_rewrite_template(cfg->>'template', var_map)),
          true
        );
      END IF;
    END IF;

    node := jsonb_set(node, '{config}', cfg, true);

    -- Normalize any input ValueRef pointing to context.variables.<name>.
    IF node ? 'inputs' AND jsonb_typeof(node->'inputs') = 'object' THEN
      inputs := node->'inputs';
      new_inputs := '{}'::jsonb;
      FOR in_rec IN SELECT key, value FROM jsonb_each(inputs) LOOP
        IF in_rec.value->>'kind' = 'path' THEN
          ref_path := in_rec.value->>'path';
          IF ref_path LIKE 'context.variables.%' THEN
            ref_var := substring(ref_path FROM length('context.variables.') + 1);
            mapped_node := var_map->>ref_var;
            IF mapped_node IS NOT NULL THEN
              new_inputs := jsonb_set(
                new_inputs,
                ARRAY[in_rec.key],
                jsonb_build_object('kind', 'output', 'blockId', mapped_node, 'port', 'text'),
                true
              );
              CONTINUE;
            END IF;
          END IF;
        END IF;
        new_inputs := jsonb_set(new_inputs, ARRAY[in_rec.key], in_rec.value, true);
      END LOOP;
      node := jsonb_set(node, '{inputs}', new_inputs, true);
    END IF;

    new_nodes := new_nodes || jsonb_build_array(node);
  END LOOP;

  RETURN jsonb_set(def, '{nodes}', new_nodes, true);
END;
$$;

UPDATE workflow_versions
SET definition = pg_temp.bp_migrate_workflow_definition(definition)
WHERE definition IS NOT NULL;

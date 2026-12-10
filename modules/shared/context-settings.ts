export interface ContextRuntimeSettings {
  includeFromMe: boolean;
  baseMessageWindow: number;
  characterLimit: number;
  redundancyMessageWindow: number;
}

export const DEFAULT_CONTEXT_SETTINGS: ContextRuntimeSettings = {
  includeFromMe: true,
  baseMessageWindow: 10,
  characterLimit: 6000,
  redundancyMessageWindow: 10,
};

interface Queryable {
  query<R extends Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: R[] }>;
}

/**
 * Shared context-window initializer for background executions (idle & scheduled).
 * Reuses the latest persisted conversation window for the chat when available,
 * or synthesizes a bounded raw-context-v1 base window that load() promotes to
 * raw-context-v2 on first read.
 */
export async function loadBackgroundContextSnapshot(
  db: Queryable,
  chatId: string,
  upperMessageIndex: string,
): Promise<unknown> {
  const row = (
    await db.query<{ snapshot: unknown }>(
      `SELECT
        COALESCE(
          (SELECT snapshot FROM conversation_context_windows
           WHERE chat_id=$1 AND trigger_message_index<$2
           ORDER BY trigger_message_index DESC LIMIT 1),
          jsonb_build_object(
            'contract','raw-context-v1',
            'afterMessageIndex',
            (SELECT COALESCE(min(message_index)-1,0)::text FROM (
              SELECT message_index FROM messages
              WHERE chat_id=$1 AND message_index<$2
                AND (s.include_from_me OR NOT is_from_me)
                AND content_redacted_at IS NULL
              ORDER BY message_index DESC LIMIT s.base_message_window
            ) recent),
            'settings',jsonb_build_object(
              'includeFromMe',s.include_from_me,
              'baseMessageWindow',s.base_message_window,
              'redundancyMessageWindow',s.redundancy_message_window,
              'characterLimit',s.character_limit
            ),
            'settingsVersion',s.version,
            'compatibilityInitialized',true
          )
        ) || jsonb_build_object('chatId',$1::text,'triggerMessageIndex',$2::text) AS snapshot
       FROM (
         SELECT include_from_me,base_message_window,redundancy_message_window,character_limit,version
         FROM conversation_context_settings WHERE id=1
         UNION ALL
         SELECT $3::boolean,$4::integer,$5::integer,$6::integer,0
         WHERE NOT EXISTS (SELECT 1 FROM conversation_context_settings WHERE id=1)
       ) s`,
      [
        chatId,
        upperMessageIndex,
        DEFAULT_CONTEXT_SETTINGS.includeFromMe,
        DEFAULT_CONTEXT_SETTINGS.baseMessageWindow,
        DEFAULT_CONTEXT_SETTINGS.redundancyMessageWindow,
        DEFAULT_CONTEXT_SETTINGS.characterLimit,
      ],
    )
  ).rows[0];
  if (!row?.snapshot) {
    throw new Error("Background context settings unavailable.");
  }
  return row.snapshot;
}

/* eslint-disable */
// AUTO-GENERATED from migrated PostgreSQL schema by scripts/generate-db-types.mjs (INV-08).
// Do not edit manually; run `pnpm db:types` after adding migrations.

import type { ColumnType, Generated } from "kysely";

export interface Database {
  admin_sessions: {
    id: string;
    token_hash: string;
    expires_at: ColumnType<Date, Date | string, Date | string>;
    last_seen_at: ColumnType<Date, Date | string, Date | string>;
    revoked_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  ai_agent_settings: {
    id: number;
    max_tool_calls: number;
    max_tool_output_characters: number;
    max_tool_duration_ms: number;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  ai_image_input_settings: {
    id: number;
    enabled: Generated<boolean>;
    include_attachments: Generated<boolean>;
    include_link_preview_images: Generated<boolean>;
    max_current_attachments: number;
    max_history_images: number;
    max_total_images: number;
    max_image_bytes: number;
    max_total_bytes: number;
    fetch_timeout_ms: number;
    detail: string;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  ai_image_inputs: {
    id: string;
    execution_id: string;
    node_id: string;
    source: string;
    source_hash: string;
    host_name: string | null;
    status: string;
    declared_mime_type: string | null;
    actual_mime_type: string | null;
    bytes: number | null;
    duration_ms: number;
    detail: string;
    error_code: string | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    diagnostics: unknown | null;
  };
  ai_provider_attempts: {
    id: string;
    execution_id: string | null;
    node_id: string | null;
    route_id: string;
    route_version: number;
    provider_id: string;
    provider_name: string;
    provider_version: number;
    model: string;
    round: number;
    sequence: number;
    status: string;
    selection_health_state: string;
    health_state: string;
    duration_ms: number;
    error_code: string | null;
    retryable: boolean | null;
    fallback_allowed: boolean | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    error_category: string | null;
    client_request_id: string | null;
    provider_request_id: string | null;
    http_status: number | null;
    request_hash: string | null;
    request_message_count: number | null;
    request_characters: number | null;
    response_bytes: number | null;
    response_body_hash: string | null;
    response_finish_reason: string | null;
    response_content_characters: number | null;
    response_reasoning_characters: number | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    reasoning_tokens: number | null;
    total_tokens: number | null;
    cached_prompt_tokens: number | null;
    cache_write_prompt_tokens: number | null;
    cache_miss_prompt_tokens: number | null;
    agent_turn: Generated<number>;
    request_trace: unknown | null;
    purpose: Generated<string>;
    background_operation_id: string | null;
    route_trace_id: string | null;
    route_phase: Generated<string>;
    image_inputs: unknown | null;
  };
  ai_provider_health: {
    provider_id: string;
    state: Generated<string>;
    consecutive_failures: Generated<number>;
    degraded_until: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    half_open_claimed_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    last_success_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    last_failure_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    last_error_code: string | null;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  ai_provider_health_events: {
    id: string;
    provider_id: string;
    from_state: string;
    to_state: string;
    reason: string;
    error_code: string | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  ai_provider_route_members: {
    provider_id: string;
    position: number;
    route_id: string;
  };
  ai_provider_routes: {
    id: string;
    name: string;
    enabled: Generated<boolean>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    deleted_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    version: Generated<number>;
    fallback_enabled: Generated<boolean>;
    retry_policy: Generated<unknown>;
    degrade_policy: Generated<unknown>;
  };
  ai_providers: {
    id: string;
    name: string;
    api_kind: string;
    base_url: string;
    model: string;
    secret_ref: string;
    parameters: Generated<unknown>;
    request_timeout_ms: number;
    enabled: Generated<boolean>;
    sort_order: number;
    version: Generated<number>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    deleted_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    encrypted_secret: string | null;
    capabilities: Generated<unknown>;
    capability_probe: Generated<unknown>;
    session_affinity: Generated<string>;
    reasoning_effort: Generated<string>;
    tool_schema_mode: Generated<string>;
    reasoning_passthrough: Generated<string>;
  };
  ai_route_traces: {
    id: string;
    execution_id: string | null;
    background_operation_id: string | null;
    purpose: string;
    node_id: string | null;
    route_id: string;
    route_name: string | null;
    route_version: number | null;
    agent_turn: number;
    phase: string;
    request_requirements: unknown;
    fallback_enabled: boolean | null;
    max_rounds: number | null;
    candidate_decisions: Generated<unknown>;
    terminal_status: string;
    terminal_code: string | null;
    duration_ms: number;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  ai_tool_executions: {
    id: string;
    execution_id: string;
    node_id: string;
    provider_id: string;
    tool_call_id: string;
    tool_name: string;
    status: string;
    duration_ms: number;
    result_count: number | null;
    query_hash: string;
    error_code: string | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    request_details: unknown | null;
    response_details: unknown | null;
  };
  ai_web_search_settings: {
    id: number;
    max_attempts: number;
    attempt_timeout_ms: number;
    retry_delay_ms: number;
    max_results: number;
    failure_policy: string;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    source_display: Generated<string>;
  };
  asr_providers: {
    id: string;
    name: string;
    protocol: string;
    endpoint: string;
    model: string;
    request_format: Generated<string>;
    encrypted_api_key: string;
    polish: Generated<boolean>;
    request_timeout_ms: number;
    max_audio_bytes: number;
    vocabulary: Generated<unknown>;
    enabled: Generated<boolean>;
    version: Generated<number>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    deleted_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
  };
  audit_events: {
    id: string;
    actor_type: string;
    actor_session_id: string | null;
    action: string;
    target_type: string;
    target_id: string | null;
    outcome: string;
    correlation_id: string;
    metadata: Generated<unknown>;
    occurred_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  bluebubbles_settings: {
    id: number;
    server_url: string;
    encrypted_access_token: string;
    encrypted_webhook_secret: string;
    send_method: string;
    request_timeout_ms: number;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    link_preview_enabled: Generated<boolean>;
    open_graph_fallback_enabled: Generated<boolean>;
    open_graph_timeout_ms: Generated<number>;
  };
  bot_attribution_jobs: {
    id: Generated<string>;
    message_id: string | null;
    workflow_id: string | null;
    status: Generated<string>;
    through_index: ColumnType<string, string | number, string | number>;
    processed: Generated<number>;
    linked: Generated<number>;
    unknown_count: Generated<number>;
    conflict_count: Generated<number>;
    lease_owner: string | null;
    lease_until: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    error_code: string | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    cursor_message: string | null;
  };
  bot_triggers: {
    id: string;
    name: string;
    conditions: unknown;
    include_from_me: Generated<boolean>;
    enabled: Generated<boolean>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    deleted_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    workflow_id: string;
    message_enabled: Generated<boolean>;
    idle_enabled: Generated<boolean>;
    scheduled_enabled: Generated<boolean>;
  };
  chat_invites: {
    activated_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    activated_chat_id: string | null;
    activated_message_id: string | null;
    activated_provider_chat_id: string | null;
    activated_sender_id: string | null;
    activation_code_hash: string;
    activation_code_hint: string;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    enable_long_term_memory: Generated<boolean>;
    encrypted_activation_code: string;
    encrypted_page_token: string;
    expires_at: ColumnType<Date, Date | string, Date | string>;
    id: Generated<string>;
    invitee_claimed_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    invitee_name: string | null;
    label: string | null;
    page_token_hash: string;
    revoked_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    status: Generated<string>;
    trigger_chat_added: Generated<boolean>;
    trigger_id: string | null;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    welcome_delivery_status: Generated<string>;
    welcome_error_code: string | null;
    welcome_provider_message_id: string | null;
    welcome_sent_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    welcome_temp_guid: Generated<string>;
    workflow_id: string;
  };
  chat_participant_identities: {
    id: string;
    chat_id: string;
    sender_id: string;
    real_name: string | null;
    nickname: string | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    memory_admin: Generated<boolean>;
  };
  chats: {
    id: string;
    provider: string;
    provider_chat_id: string;
    type: string;
    display_name: string | null;
    enabled: Generated<boolean>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    version: Generated<number>;
    participant_identity_version: Generated<number>;
    next_message_index: ColumnType<
      string,
      string | number | undefined,
      string | number
    >;
    deleted_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    bot_identity_revision: Generated<number>;
    bot_memory_rebuild_required: Generated<boolean>;
  };
  conversation_context_settings: {
    id: number;
    include_from_me: Generated<boolean>;
    base_message_window: Generated<number>;
    redundancy_message_window: Generated<number>;
    character_limit: Generated<number>;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    ordering_delay_ms: Generated<number>;
  };
  conversation_context_windows: {
    chat_id: string;
    trigger_message_index: ColumnType<string, string | number, string | number>;
    snapshot: unknown;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  data_export_jobs: {
    id: string;
    actor_type: string;
    actor_session_id: string | null;
    chat_id: string;
    sent_from: ColumnType<Date, Date | string, Date | string>;
    sent_to: ColumnType<Date, Date | string, Date | string>;
    include_messages: boolean;
    include_executions: boolean;
    snapshot_at: ColumnType<Date, Date | string, Date | string>;
    message_count: number;
    execution_count: number;
    estimated_bytes: ColumnType<string, string | number, string | number>;
    status: string;
    expires_at: ColumnType<Date, Date | string, Date | string>;
    confirmed_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    downloaded_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    revoked_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  data_retention_settings: {
    id: number;
    execution_detail_days: Generated<number>;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  generated_image_artifacts: {
    id: string;
    execution_id: string;
    node_id: string;
    run_id: string;
    plugin_id: string;
    server: string;
    provider_chat_id: string;
    storage_key: string;
    sha256: string;
    size: number;
    width: number | null;
    height: number | null;
    state: string;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    expires_at: ColumnType<Date, Date | string, Date | string>;
    deleted_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    filename: Generated<string>;
    mime_type: Generated<string>;
    file_type: Generated<string>;
  };
  idle_attempts: {
    id: string;
    chat_id: string;
    generation: ColumnType<string, string | number, string | number>;
    trigger_id: string;
    execution_id: string | null;
    trigger_updated_at: ColumnType<Date, Date | string, Date | string>;
    state: string;
    workflow_day: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    workflow_id: string;
    workflow_revision: Generated<number>;
  };
  idle_chat_activity: {
    chat_id: string;
    generation: ColumnType<
      string,
      string | number | undefined,
      string | number
    >;
    consumed_generation: ColumnType<
      string,
      string | number | undefined,
      string | number
    >;
    last_activity_at: ColumnType<Date, Date | string, Date | string>;
    last_human_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    last_message_index: ColumnType<
      string,
      string | number | undefined,
      string | number
    >;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    last_activity_source: Generated<string>;
  };
  idle_trigger_checks: {
    trigger_id: string;
    chat_id: string;
    generation: ColumnType<string, string | number, string | number>;
    next_check_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    workflow_id: string;
    workflow_revision: Generated<number>;
  };
  image_summary_content_leases: {
    chat_id: string;
    image_content_hash: string;
    strategy_fingerprint: string;
    job_id: string;
    token: string;
    expires_at: ColumnType<Date, Date | string, Date | string>;
  };
  inbound_events: {
    id: string;
    provider: string;
    external_event_id: string;
    correlation_id: string;
    event_type: string;
    received_at: ColumnType<Date, Date | string | undefined, Date | string>;
    status: string;
    payload_hash: string;
    error_code: string | null;
    error_summary: string | null;
    automation_outcome: Generated<string>;
    reply_wake_policy: string | null;
    reply_wake_status: string | null;
    reply_wake_workflow_id: string | null;
    reply_wake_decision: string | null;
    reply_wake_result: string | null;
    reply_wake_trigger_id: string | null;
    automation_payload: unknown | null;
    source: Generated<string>;
    reply_wake_workflow_revision: number | null;
  };
  invite_settings: {
    bot_avatar_data_url: string | null;
    bot_display_name: Generated<string>;
    bot_imessage_address: string | null;
    bot_tagline: Generated<string>;
    brand_footer_text: Generated<string>;
    brand_footer_url: string | null;
    default_expiry_hours: Generated<number>;
    enabled: Generated<boolean>;
    id: number;
    privacy_notice: Generated<string>;
    public_base_url: string | null;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    vcard_name: string | null;
    version: Generated<number>;
    welcome_message_template: Generated<string>;
  };
  meme_assets: {
    id: string;
    name: string;
    description: Generated<string>;
    tags: Generated<unknown>;
    summary: string | null;
    summary_manual: Generated<boolean>;
    candidate_summary: string | null;
    summary_status: Generated<string>;
    summary_error: string | null;
    enabled: Generated<boolean>;
    mime_type: string;
    size: number;
    width: number;
    height: number;
    hash: string;
    storage_key: string;
    version: Generated<number>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    deleted_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    collection_id: string | null;
    collection_joined_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    summary_input_version: Generated<number>;
    usage_count: ColumnType<
      string,
      string | number | undefined,
      string | number
    >;
    last_used_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
  };
  meme_collections: {
    id: string;
    name: string;
    description: Generated<string>;
    cover_meme_id: string | null;
    version: Generated<number>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  meme_summary_jobs: {
    id: string;
    meme_id: string;
    base_version: number;
    candidate: Generated<boolean>;
    status: Generated<string>;
    attempt: Generated<number>;
    lease_owner: string | null;
    lease_until: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    next_attempt_at: ColumnType<Date, Date | string | undefined, Date | string>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    input_version: number | null;
  };
  memory_chats: {
    chat_id: string;
    enabled: Generated<boolean>;
    from_index: ColumnType<string, string | number, string | number>;
    version: Generated<number>;
  };
  memory_chunk_sources: {
    chunk_id: string;
    message_id: string;
    source_hash: string;
    start_offset: number;
    end_offset: number;
  };
  memory_chunks: {
    id: string;
    chat_id: string;
    generation_id: string;
    from_index: ColumnType<string, string | number, string | number>;
    through_index: ColumnType<string, string | number, string | number>;
    text: string | null;
    keywords: Generated<string>;
    content_hash: string;
    valid: Generated<boolean>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    bot_identity_revision: Generated<number>;
  };
  memory_embeddings: {
    chunk_id: string;
    dimensions: number;
    embedding: string | null;
    embedding_half: string | null;
    chat_id: string;
    generation_id: string;
  };
  memory_generations: {
    id: string;
    config: unknown;
    encrypted_secret: string | null;
    identity: string;
    status: string;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    retired_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
  };
  memory_indexed_messages: {
    generation_id: string;
    message_id: string;
  };
  memory_job_items: {
    job_id: string;
    message_id: string;
    message_index: ColumnType<string, string | number, string | number>;
    characters: number;
    state: Generated<string>;
  };
  memory_jobs: {
    id: Generated<string>;
    chat_id: string;
    generation_id: string;
    reason: string;
    from_index: ColumnType<string, string | number, string | number>;
    through_index: ColumnType<string, string | number, string | number>;
    cursor_index: ColumnType<string, string | number, string | number>;
    range_from: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    range_to: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    status: Generated<string>;
    attempts: Generated<number>;
    lease_owner: string | null;
    lease_until: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    next_attempt_at: ColumnType<Date, Date | string | undefined, Date | string>;
    error_code: string | null;
    version: Generated<number>;
    request_key: string | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    progress_scope: string | null;
    progress_samples: Generated<unknown>;
    progress_started_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    progress_last_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    progress_worker: string | null;
    bot_identity_revision: Generated<number>;
    error_detail: unknown | null;
    auto_retries: Generated<number>;
    auto_retry_until: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
  };
  memory_retrieval_sources: {
    retrieval_id: string;
    ref: string;
    message_id: string;
    source_hash: string;
    start_offset: Generated<number>;
    end_offset: number | null;
  };
  memory_retrievals: {
    id: string;
    chat_id: string;
    execution_id: string | null;
    generation_id: string;
    upper_index: ColumnType<string, string | number, string | number>;
    status: Generated<string>;
    mode: string | null;
    duration_ms: Generated<number>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  memory_settings: {
    id: number;
    enabled: Generated<boolean>;
    config: unknown;
    encrypted_secret: string | null;
    version: Generated<number>;
    request_timeout_seconds: Generated<number>;
    generation_retention_days: Generated<number>;
  };
  message_audio_transcripts: {
    id: string;
    message_id: string;
    provider_attachment_id: string;
    attachment_index: number;
    config_fingerprint: string;
    status: string;
    text: string | null;
    text_kind: string | null;
    audio_content_hash: string | null;
    audio_format: string | null;
    audio_bytes: number | null;
    asr_provider_id: string | null;
    provider: string;
    model: string;
    request_id: string | null;
    usage: unknown | null;
    error_code: string | null;
    attempt_count: Generated<number>;
    duration_ms: number | null;
    lease_token: string | null;
    lease_expires_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    completed_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  message_bot_attributions: {
    message_id: string;
    delivery_id: string;
    execution_id: string;
    workflow_id: string;
    node_id: string;
    nickname: string | null;
    identity_version: Generated<number>;
    basis: string;
    revision: Generated<number>;
    linked_at: ColumnType<Date, Date | string | undefined, Date | string>;
    workflow_revision: Generated<number>;
  };
  message_image_summaries: {
    id: string;
    message_id: string;
    source_type: string;
    source_key: string;
    attachment_ref: string;
    image_content_hash: string | null;
    summary: string | null;
    status: string;
    provider_id: string | null;
    provider_name: string | null;
    model: string | null;
    contract_version: Generated<string>;
    attempt_count: Generated<number>;
    error_code: string | null;
    duration_ms: number | null;
    lease_owner: string | null;
    lease_expires_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    next_attempt_at: ColumnType<Date, Date | string | undefined, Date | string>;
    generated_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    strategy_fingerprint: string | null;
    result_origin: string | null;
    reused_from_id: string | null;
    reused_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    content_lease_token: string | null;
    content_wait_count: Generated<number>;
  };
  message_reconcile_cursors: {
    provider: string;
    last_rowid: ColumnType<string, string | number, string | number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  message_revision_jobs: {
    id: string;
    event_key: string;
    provider_message_id: string;
    kind: string;
    correlation_id: string;
    source_time: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    payload_hash: string;
    status: Generated<string>;
    reason: string | null;
    attempts: Generated<number>;
    next_attempt_at: ColumnType<Date, Date | string | undefined, Date | string>;
    lease_id: string | null;
    lease_until: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    completed_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
  };
  messages: {
    id: string;
    provider: string;
    provider_message_id: string;
    chat_id: string;
    sender_id: string | null;
    sent_at: ColumnType<Date, Date | string, Date | string>;
    body: string | null;
    content_type: string;
    is_from_me: boolean;
    content_hash: string;
    attachments: Generated<unknown>;
    source_event_id: string;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    content_redacted_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    link_preview_status: Generated<string>;
    link_previews: Generated<unknown>;
    link_preview_error_code: string | null;
    link_preview_diagnostics: Generated<unknown>;
    link_preview_fetched_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    message_index: ColumnType<string, string | number, string | number>;
    bot_attribution_issue: string | null;
    revision_state: Generated<string>;
    revision_number: ColumnType<
      string,
      string | number | undefined,
      string | number
    >;
    edited_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    revision_source_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    revision_hash: string | null;
    reply_target_guid: string | null;
    reply_part: string | null;
    retracted_body: string | null;
  };
  network_settings: {
    id: number;
    trusted_fake_ip_hosts: Generated<unknown>;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  node_executions: {
    id: string;
    execution_id: string;
    node_id: string;
    node_type: string;
    node_version: number;
    attempt: number;
    status: string;
    input_summary: Generated<unknown>;
    output_summary: Generated<unknown>;
    error_code: string | null;
    error_summary: string | null;
    retryable: boolean | null;
    started_at: ColumnType<Date, Date | string | undefined, Date | string>;
    completed_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    duration_ms: number | null;
  };
  outbound_deliveries: {
    id: string;
    execution_id: string;
    node_id: string;
    idempotency_key: string;
    provider: string;
    provider_chat_id: string;
    reply_to_provider_message_id: string | null;
    body_hash: string;
    provider_temp_guid: string;
    provider_message_id: string | null;
    status: string;
    attempt_count: Generated<number>;
    error_code: string | null;
    error_summary: string | null;
    retryable: boolean | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    confirmed_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    bot_identity: unknown | null;
    kind: Generated<string>;
    meme_id: string | null;
    meme_name: string | null;
    file_hash: string | null;
    parent_delivery_id: string | null;
    closed_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    duration_ms: number | null;
    send_lease_until: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    usage_counted: Generated<boolean>;
    generated_image_id: string | null;
  };
  outbound_reply_plans: {
    id: string;
    execution_id: string;
    node_id: string;
    artifact_id: string | null;
    encrypted_text: string | null;
    text_delivery_id: string | null;
    image_delivery_id: string;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    media_kind: Generated<string>;
    media_optional: Generated<boolean>;
  };
  plugin_authorizations: {
    id: string;
    plugin_id: string;
    workflow_id: string;
    chat_scope: string;
    chat_id: string | null;
    allow_read: Generated<boolean>;
    allow_write: Generated<boolean>;
    allow_destructive: Generated<boolean>;
    extra_allowed_tools: Generated<unknown>;
    excluded_tools: Generated<unknown>;
    enabled: Generated<boolean>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  plugin_imports: {
    id: string;
    state: string;
    source: unknown;
    directories: Generated<unknown>;
    package_hash: string | null;
    error_code: string | null;
    installed_plugin_id: string | null;
    installed_package_name: string | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  plugin_package_versions: {
    package_name: string;
    hash: string;
    package_version: string;
    source: unknown;
    metadata: unknown;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  plugin_packages: {
    package_name: string;
    active_hash: string;
    active_version: string;
    source: unknown;
    metadata: unknown;
    version: Generated<number>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  plugin_runtime_settings: {
    id: number;
    catalogue_characters: Generated<number>;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  plugin_versions: {
    plugin_id: string;
    hash: string;
    package_version: string;
    source: unknown;
    metadata: unknown;
    encrypted_config: string;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  plugins: {
    id: string;
    name: string;
    package_name: string;
    display_name: string | null;
    instance_note: string | null;
    enabled: Generated<boolean>;
    version: Generated<number>;
    revision: string;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  role_memory_document_versions: {
    id: string;
    document_id: string;
    version_number: number;
    status: string;
    source: string;
    content_markdown: string;
    content_hash: string;
    char_count: number;
    change_reason: Generated<string>;
    source_from_message_index: ColumnType<
      string | null,
      string | number | null,
      string | number | null
    >;
    source_to_message_index: ColumnType<
      string | null,
      string | number | null,
      string | number | null
    >;
    evidence_message_indexes: Generated<string[]>;
    reflection_job_id: string | null;
    created_by: Generated<string>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    member_entries: Generated<unknown>;
    member_request_id: string | null;
    member_request_hash: string | null;
    removed_entry_hash: string | null;
  };
  role_memory_documents: {
    id: string;
    workflow_id: string;
    scope_type: string;
    chat_id: string | null;
    slot_type: Generated<string>;
    slot_key: string;
    active_version_id: string | null;
    active_version_number: Generated<number>;
    content_markdown: Generated<string>;
    content_hash: Generated<string>;
    char_count: Generated<number>;
    last_reflected_message_index: ColumnType<
      string,
      string | number | undefined,
      string | number
    >;
    staging_notes: string | null;
    last_reflected_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  role_memory_reflection_jobs: {
    id: string;
    workflow_id: string;
    document_id: string;
    scope_type: string;
    chat_id: string | null;
    trigger_kind: string;
    status: string;
    rejection_code: string | null;
    from_message_index: ColumnType<
      string,
      string | number | undefined,
      string | number
    >;
    to_message_index: ColumnType<
      string,
      string | number | undefined,
      string | number
    >;
    input_message_count: Generated<number>;
    result_version_id: string | null;
    change_reason: string | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    total_tokens: number | null;
    duration_ms: number | null;
    lease_owner: string | null;
    lease_expires_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    attempt_count: Generated<number>;
    error_code: string | null;
    error_summary: string | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    started_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    completed_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
  };
  role_memory_settings: {
    workflow_id: string;
    enabled: Generated<boolean>;
    reflection_route_id: string | null;
    bot_memory_enabled: Generated<boolean>;
    chat_memory_enabled: Generated<boolean>;
    idle_threshold_minutes: Generated<number>;
    min_delta_messages: Generated<number>;
    max_batch_messages: Generated<number>;
    chat_max_chars: Generated<number>;
    bot_max_chars: Generated<number>;
    daily_bot_reflection_hour: Generated<number>;
    authorized_chat_ids: Generated<string[]>;
    version: Generated<number>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  scheduled_task_deletions: {
    task_id: string;
    creation_key: string;
    version: number;
    reason: string;
    deleted_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  scheduled_task_events: {
    id: string;
    task_id: string;
    event_type: string;
    actor_type: string;
    actor_id: string | null;
    source_execution_id: string | null;
    from_version: number | null;
    to_version: number;
    change_data: unknown | null;
    reason_code: string | null;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  scheduled_task_occurrences: {
    id: string;
    task_id: string;
    occurrence_number: ColumnType<string, string | number, string | number>;
    task_version: number;
    scheduled_at: ColumnType<Date, Date | string, Date | string>;
    expires_at: ColumnType<Date, Date | string, Date | string>;
    snapshot: unknown | null;
    status: string;
    reason_code: string | null;
    consumed: Generated<boolean>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    finished_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
  };
  scheduled_task_operations: {
    operation_key: string;
    task_id: string;
    result: unknown;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  scheduled_task_restore_guard: {
    id: number;
  };
  scheduled_task_runs: {
    id: string;
    task_id: string;
    task_version: number;
    execution_id: string;
    task_snapshot: unknown | null;
    history_boundary: ColumnType<string, string | number, string | number>;
    phase: Generated<string>;
    lease_owner: string;
    lease_expires_at: ColumnType<Date, Date | string, Date | string>;
    lease_generation: Generated<number>;
    generation_mode: string | null;
    outcome: string | null;
    reason_code: string | null;
    accepted_at: ColumnType<Date, Date | string | undefined, Date | string>;
    finished_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    occurrence_id: string;
    workflow_id: string;
    workflow_revision: Generated<number>;
  };
  scheduled_task_settings: {
    id: number;
    paused: Generated<boolean>;
    pending_limit: Generated<number>;
    catchup_minutes: Generated<number>;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    paused_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    retention_days: Generated<number>;
  };
  scheduled_tasks: {
    id: string;
    chat_id: string;
    workflow_id: string;
    creator_sender_id: string;
    source_message_id: string | null;
    source_execution_id: string | null;
    request_snapshot: string | null;
    content: string | null;
    scheduled_at: ColumnType<Date, Date | string, Date | string>;
    timezone: string;
    expires_at: ColumnType<Date, Date | string, Date | string>;
    status: Generated<string>;
    version: Generated<number>;
    creation_key: string;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    finished_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    schedule: unknown;
    lifecycle: Generated<string>;
    consumed_count: Generated<number>;
    occurrence_sequence: ColumnType<
      string,
      string | number | undefined,
      string | number
    >;
    resume_after: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    summary: string | null;
    execution_version: Generated<number>;
  };
  schema_migrations: {
    name: string;
    applied_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  sensitive_operation_grants: {
    session_id: string;
    verified_at: ColumnType<Date, Date | string, Date | string>;
    expires_at: ColumnType<Date, Date | string, Date | string>;
  };
  workflow_bot_identities: {
    workflow_id: string;
    nickname: string;
    first_nickname: string;
    version: Generated<number>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  workflow_executions: {
    id: string;
    provider: string;
    external_event_id: string;
    source_message_id: string | null;
    trigger_id: string;
    correlation_id: string;
    status: string;
    current_node_id: string | null;
    error_code: string | null;
    error_summary: string | null;
    next_retry_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    started_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    completed_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    retry_of_execution_id: string | null;
    recovery_attempt: Generated<number>;
    trigger_message_index: ColumnType<
      string | null,
      string | number | null,
      string | number | null
    >;
    context_snapshot: unknown | null;
    bot_identity: unknown | null;
    trigger_event: unknown | null;
    target_chat_id: string | null;
    startup_closure: unknown | null;
    message_match_source: string | null;
    history_boundary: Generated<unknown | null>;
    details_purged_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    workflow_id: string;
    workflow_revision: Generated<number>;
    definition_snapshot: unknown;
  };
  workflow_interaction_policies: {
    id: Generated<string>;
    workflow_id: string;
    capability: string;
    chat_scope: string;
    chat_id: string | null;
    enabled: Generated<boolean>;
    config: Generated<unknown>;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  workflows: {
    id: string;
    name: string;
    status: string;
    created_at: ColumnType<Date, Date | string | undefined, Date | string>;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
    deleted_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    definition: unknown;
    revision: Generated<number>;
    published_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
    draft_definition: unknown | null;
    draft_revision: number | null;
    draft_created_at: ColumnType<
      Date | null,
      Date | string | null,
      Date | string | null
    >;
  };
}

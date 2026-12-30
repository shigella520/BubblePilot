import { WorkflowStartupRecovery } from "../modules/workflow/startup-recovery.js";
import { MessageRevisionService } from "../modules/archive/message-revision-service.js";
import { ManagedMessageDetailClient } from "../modules/integrations/bluebubbles/message-detail.js";
import { BlueBubblesAttachmentDownloader } from "../modules/integrations/bluebubbles/attachment-download.js";
import { createPostgresPool } from "../modules/shared/postgres-pool.js";
import { createAttachmentAgentCapability } from "../modules/attachments/attachment-agent-capability.js";
import { createGeneratedImageAgentCapability } from "../modules/generated-images/image-agent-capability.js";
import { createMemeAgentCapability } from "../modules/memes/meme-agent-capability.js";
import { createMemoryAgentCapability } from "../modules/memory/memory-agent-capability.js";
import { createPluginAgentCapability } from "../modules/plugins/plugin-agent-capability.js";
import { AttachmentService } from "../modules/attachments/attachment-service.js";
import { AttachmentStore } from "../modules/attachments/attachment-store.js";
import { GeneratedImageStore } from "../modules/generated-images/image-store.js";
import { GeneratedImageDelivery } from "../modules/generated-images/image-delivery.js";
import { TaskService } from "../modules/scheduled-tasks/task-service.js";
import { TaskScheduler } from "../modules/scheduled-tasks/task-scheduler.js";
import { DEFAULT_CONTEXT_GLOBAL_SETTINGS } from "../modules/workflow/context-settings-types.js";
import { IdleScheduler } from "../modules/workflow/idle-scheduler.js";
import { runtimeTimeZone } from "../modules/workflow/context-time.js";
import { PluginService } from "../modules/plugins/plugin-service.js";
import { NetworkSettings } from "../modules/shared/network-settings.js";
import { OpenGraphClient } from "../modules/integrations/bluebubbles/open-graph-client.js";
import { PluginStorage } from "../modules/plugins/plugin-storage.js";
import { ChatAttachmentSourceRepository } from "../modules/ai/chat-image-source.js";
import { MemeDeliveryService } from "../modules/memes/meme-delivery-service.js";
import { PostgresMemeRepository } from "../modules/memes/postgres-meme-repository.js";
import { LocalMemeFileStore } from "../modules/memes/file-store.js";
import { MemeService } from "../modules/memes/meme-service.js";
import { BotIdentityService } from "../modules/identity/bot-identity-service.js";
import {
  InteractionPolicyService,
  PostgresInteractionPolicyRepository,
} from "../modules/capabilities/index.js";
import {
  InviteService,
  PostgresInviteRepository,
} from "../modules/invites/index.js";
import { AgentSettingsService } from "../modules/ai/agent-settings-service.js";
import { PostgresAgentSettingsRepository } from "../modules/ai/postgres-agent-settings-repository.js";
import { MemoryRepository } from "../modules/memory/memory-repository.js";
import { MemoryService } from "../modules/memory/memory-service.js";
import { buildApplication } from "./application.js";
import { loadConfig } from "./config.js";
import { AiManagementService } from "../modules/ai/ai-management-service.js";
import { AiRoutingService } from "../modules/ai/ai-routing-service.js";
import { OpenAiCompatibleClient } from "../modules/ai/openai-compatible-client.js";
import { AiRawRequestStore } from "../modules/ai/ai-raw-request-store.js";
import { AgentRunner } from "../modules/ai/agent-runner.js";
import { SearxngWebSearchTool } from "../modules/ai/web-search-tool.js";
import { PostgresAiRepository } from "../modules/ai/postgres-ai-repository.js";
import { PostgresWebSearchSettingsRepository } from "../modules/ai/postgres-web-search-settings-repository.js";
import { EnvironmentSecretResolver } from "../modules/ai/secret-resolver.js";
import { WebSearchSettingsService } from "../modules/ai/web-search-settings-service.js";
import { PostgresImageInputSettingsRepository } from "../modules/ai/postgres-image-input-settings-repository.js";
import { ImageInputSettingsService } from "../modules/ai/image-input-settings-service.js";
import { NativeImageInputService } from "../modules/ai/native-image-input.js";
import {
  ImageSummaryService,
  ImageSummaryWorker,
} from "../modules/ai/image-summary-service.js";
import { PostgresImageSummaryRepository } from "../modules/ai/postgres-image-summary-repository.js";
import { AuthService } from "../modules/auth/auth-service.js";
import { PostgresAuthRepository } from "../modules/auth/postgres-auth-repository.js";
import { DataExportService } from "../modules/export/export-service.js";
import { PostgresDataExportRepository } from "../modules/export/postgres-export-repository.js";
import { PostgresArchiveRepository } from "../modules/archive/postgres-archive-repository.js";
import {
  MessageRetentionService,
  MessageRetentionWorker,
} from "../modules/archive/message-retention-service.js";
import { ManagedBlueBubblesReplyGateway } from "../modules/integrations/bluebubbles/managed-reply-gateway.js";
import { PostgresBlueBubblesSettingsRepository } from "../modules/integrations/bluebubbles/postgres-settings-repository.js";
import { PendingAutomationStore } from "../modules/workflow/inbound-automation.js";
import {
  BlueBubblesRestMessageSource,
  PostgresReconcileStore,
} from "../modules/integrations/bluebubbles/message-reconciler.js";
import { DataHousekeeping } from "../modules/maintenance/data-housekeeping.js";
import { DataRetentionSettingsRepository } from "../modules/maintenance/data-retention-settings.js";
import { SettingsCipher } from "../modules/shared/settings-cipher.js";
import { BlueBubblesSettingsService } from "../modules/integrations/bluebubbles/settings-service.js";
import { ManagedLinkPreviewEnricher } from "../modules/integrations/bluebubbles/link-preview-enricher.js";
import {
  AsrProviderService,
  TranscriptRepository,
  TranscriptionService,
} from "../modules/speech/index.js";
import {
  MemberMemoryTools,
  PostgresRoleMemoryRepository,
  RoleMemoryScheduler,
  RoleMemoryService,
} from "../modules/role-memory/index.js";
import { createDefaultNodeRegistry } from "../modules/workflow/node-registry.js";
import { InProcessWorkflowExecutionDispatcher } from "../modules/workflow/execution-dispatcher.js";
import { PostgresWorkflowRepository } from "../modules/workflow/postgres-workflow-repository.js";
import { WorkflowEngine } from "../modules/workflow/workflow-engine.js";
import { isScheduledTaskEvent } from "../modules/workflow/workflow-event.js";
import { ConversationContextService } from "../modules/workflow/conversation-context-service.js";
import { PostgresContextSettingsRepository } from "../modules/workflow/postgres-context-settings-repository.js";
import { ContextSettingsService } from "../modules/workflow/context-settings-service.js";

const config = loadConfig();
// Acquire before constructing services, running startup collectors, or accepting work.
const startupRecovery = new WorkflowStartupRecovery(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
  () => {
    // Fail-stop: do not allow requests or late tool results after losing runtime ownership.
    console.error("WORKFLOW_RUNTIME_LOCK_LOST");
    process.exit(1);
  },
);
const startupReport = await startupRecovery.start();
const botIdentity = new BotIdentityService(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const repository = new PostgresArchiveRepository(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const workflowRepository = new PostgresWorkflowRepository(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const aiRepository = new PostgresAiRepository(
  config.databaseUrl,
  config.settingsEncryptionKey,
  config.databaseQueryTimeoutMs,
);
const agentSettingsRepository = new PostgresAgentSettingsRepository(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const agentSettings = new AgentSettingsService(agentSettingsRepository);
const webSearchSettingsRepository = new PostgresWebSearchSettingsRepository(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const webSearchSettings = new WebSearchSettingsService(
  webSearchSettingsRepository,
  {
    maxAttempts: 2,
    attemptTimeoutMs: 8_000,
    retryDelayMs: 300,
    maxResults: 5,
    failurePolicy: "mode-default",
    sourceDisplay: "full",
  },
);
const imageInputSettingsRepository = new PostgresImageInputSettingsRepository(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const networkSettings = new NetworkSettings(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const imageInputSettings = new ImageInputSettingsService(
  imageInputSettingsRepository,
  {
    enabled: false,
    includeAttachments: true,
    includeLinkPreviewImages: true,
    maxCurrentAttachments: 4,
    maxHistoryImages: 2,
    maxTotalImages: 6,
    maxImageBytes: 10 * 1024 * 1024,
    maxTotalBytes: 20 * 1024 * 1024,
    fetchTimeoutMs: 15_000,
    detail: "high",
  },
);
const authRepository = new PostgresAuthRepository(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const dataExportRepository = new PostgresDataExportRepository(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const blueBubblesSettingsRepository = new PostgresBlueBubblesSettingsRepository(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const blueBubblesSettings = new BlueBubblesSettingsService(
  blueBubblesSettingsRepository,
  new SettingsCipher(config.settingsEncryptionKey),
  {
    serverUrl: config.blueBubblesServerUrl,
    accessToken: config.blueBubblesAccessToken,
    webhookSecret: config.blueBubblesWebhookSecret,
    sendMethod: config.blueBubblesSendMethod,
    requestTimeoutMs: config.blueBubblesRequestTimeoutMs,
    linkPreviewEnabled: true,
    openGraphFallbackEnabled: true,
    openGraphTimeoutMs: 5_000,
  },
);
const authService = new AuthService(authRepository, {
  loginPasswordHash: config.loginPasswordHash,
  sensitiveOperationPasswordHash: config.sensitiveOperationPasswordHash,
  sessionTtlSeconds: config.adminSessionTtlSeconds,
  sensitiveOperationTtlSeconds: config.sensitiveOperationTtlSeconds,
});
const secretResolver = new EnvironmentSecretResolver();
const aiRawRequestStore = new AiRawRequestStore(20);
const aiClient = new OpenAiCompatibleClient(
  secretResolver,
  undefined,
  aiRawRequestStore,
);
const aiRouting = new AiRoutingService(
  aiRepository,
  aiClient,
  secretResolver,
  config.enableWebSearch ?? false,
);
const webSearchTool = new SearxngWebSearchTool({
  baseUrl: config.searxngBaseUrl ?? "http://searxng:8080",
  engines: config.searxngEngines ?? [],
  language: config.searxngLanguage ?? "zh-CN",
  timeoutMs: 8_000,
  maxResults: 5,
});
const aiManagement = new AiManagementService(
  aiRepository,
  aiClient,
  secretResolver,
  config.enableWebSearch ?? false,
  webSearchTool,
  undefined,
  imageInputSettings,
);
const memoryService = new MemoryService(
  new MemoryRepository(config.databaseUrl, config.settingsEncryptionKey),
);
const memeRepository = new PostgresMemeRepository(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
const memeService = new MemeService(
  memeRepository,
  new LocalMemeFileStore(config.memeStoragePath ?? "./data/memes"),
  aiRepository,
  aiRouting,
);
const plugins = new PluginService(
  config.databaseUrl,
  new PluginStorage(config.pluginStoragePath ?? "./data/plugins"),
  config.settingsEncryptionKey,
  networkSettings.trustedHosts,
);
await plugins.init();
const attachmentStore = new AttachmentStore(
  config.attachmentTempPath ?? "/tmp/bubblepilot-attachments",
  (config.attachmentTempMaxMiB ?? 256) * 1024 * 1024,
);
await attachmentStore.init([
  config.pluginStoragePath ?? "./data/plugins",
  config.memeStoragePath ?? "./data/memes",
  "./apps/web/dist",
  "./dist",
  "./public",
]);
const attachmentService = new AttachmentService(
  memoryService.repository.pool,
  new BlueBubblesAttachmentDownloader(blueBubblesSettings),
  attachmentStore,
);
const generatedImages = new GeneratedImageStore(
  memoryService.repository.pool,
  config.generatedImageStoragePath ?? "./data/generated-images",
  (config.generatedImageStorageMaxMiB ?? 1024) * 1024 * 1024,
  config.generatedImageRetentionDays ?? 30,
);
await generatedImages.init([
  config.pluginStoragePath ?? "./data/plugins",
  config.memeStoragePath ?? "./data/memes",
  config.attachmentTempPath ?? "/tmp/bubblepilot-attachments",
  "./apps/web/dist",
  "./dist",
  "./public",
]);
const aiAgent = new AgentRunner(
  aiRouting,
  webSearchTool,
  aiRepository,
  webSearchSettings,
  undefined,
  agentSettings,
  {
    memory: createMemoryAgentCapability(memoryService),
    memes: createMemeAgentCapability(memeRepository),
    plugins: createPluginAgentCapability(plugins),
    attachments: createAttachmentAgentCapability(attachmentService),
    generatedImages: createGeneratedImageAgentCapability(generatedImages),
  },
);
const imageSummaryRepository = new PostgresImageSummaryRepository(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
);
// Speech: administrator-defined ASR providers; keys encrypted at rest.
const speechPool = createPostgresPool(
  config.databaseUrl,
  3,
  config.databaseQueryTimeoutMs,
);
const asrProviders = new AsrProviderService(
  speechPool,
  new SettingsCipher(config.settingsEncryptionKey),
);
const transcriptRepository = new TranscriptRepository(speechPool);
const speechAudioDownloader = new BlueBubblesAttachmentDownloader(
  blueBubblesSettings,
);
const transcription = new TranscriptionService(
  asrProviders,
  transcriptRepository,
  speechAudioDownloader,
);
const conversationContext = new ConversationContextService(
  config.databaseUrl,
  config.databaseQueryTimeoutMs,
  imageSummaryRepository,
  transcriptRepository,
);
const contextSettings = new ContextSettingsService(
  new PostgresContextSettingsRepository(
    config.databaseUrl,
    config.databaseQueryTimeoutMs,
  ),
  DEFAULT_CONTEXT_GLOBAL_SETTINGS,
);
const messageRetention =
  config.messageRetentionDays > 0
    ? new MessageRetentionWorker(
        new MessageRetentionService(
          repository,
          config.messageRetentionDays,
          10_000,
        ),
      )
    : undefined;
memoryService.onEmbeddingFailure = (event) => {
  application.log.warn(event, "Memory embedding failure");
};
const replyGateway = new ManagedBlueBubblesReplyGateway(
  blueBubblesSettings,
  (diagnostic) => {
    application.log.warn(diagnostic, "BlueBubbles delivery diagnostic");
  },
);
const linkPreviewEnricher = new ManagedLinkPreviewEnricher(
  blueBubblesSettings,
  new OpenGraphClient(networkSettings.trustedHosts),
);
const nativeImageInput = new NativeImageInputService(
  imageInputSettings,
  blueBubblesSettings,
  aiRepository,
  undefined,
  new ChatAttachmentSourceRepository(memoryService.repository.pool),
  networkSettings.trustedHosts,
);
const imageSummaryWorker = new ImageSummaryWorker(
  imageSummaryRepository,
  new ImageSummaryService(
    imageSummaryRepository,
    aiRepository,
    aiRouting,
    nativeImageInput,
  ),
);
const memeDelivery = new MemeDeliveryService(
  memeRepository.pool,
  memeService,
  replyGateway,
  new SettingsCipher(config.settingsEncryptionKey),
);
const imageDelivery = new GeneratedImageDelivery(
  memoryService.repository.pool,
  generatedImages,
  replyGateway,
  new SettingsCipher(config.settingsEncryptionKey),
);
const interactionPolicies = new InteractionPolicyService(
  new PostgresInteractionPolicyRepository(memoryService.repository.pool),
);
const tasks = new TaskService(
  memoryService.repository.pool,
  workflowRepository,
  interactionPolicies,
);
const roleMemoryRepository = new PostgresRoleMemoryRepository(
  memoryService.repository.pool,
);
const roleMemoryService = new RoleMemoryService(
  roleMemoryRepository,
  aiRouting,
);
const inviteService = new InviteService(
  new PostgresInviteRepository(memoryService.repository.pool),
  new SettingsCipher(config.settingsEncryptionKey),
  replyGateway,
);
const roleMemoryScheduler = new RoleMemoryScheduler(
  roleMemoryRepository,
  roleMemoryService,
  {
    timeZone: runtimeTimeZone(),
    onError: (error) => {
      application.log.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "Role memory reflection tick failed",
      );
    },
  },
);
const workflowEngine = new WorkflowEngine(
  workflowRepository,
  createDefaultNodeRegistry(workflowRepository, replyGateway, {
    archive: repository,
    aiRouting,
    aiAgent,
    tasks,
    memeDelivery,
    imageDelivery,
    imageInput: nativeImageInput,
    conversationContext,
    contextSettings,
    imageSummaries: imageSummaryRepository,
    transcription: { service: transcription, stored: transcriptRepository },
    roleMemory: roleMemoryService,
    memberMemory: new MemberMemoryTools(roleMemoryRepository),
  }),
  {
    maxConcurrency: config.workflowMaxConcurrency,
    queueCapacity: config.workflowQueueCapacity,
    queueWaitMs: config.workflowQueueWaitMs,
    interactionPolicies,
  },
);
const workflowDispatcher = new InProcessWorkflowExecutionDispatcher(
  workflowEngine,
);
const idleScheduler = new IdleScheduler(
  memoryService.repository.pool,
  workflowRepository,
  workflowEngine,
  runtimeTimeZone(),
  undefined,
  () =>
    application.log.error(
      { code: "IDLE_SCHEDULER_FAILED" },
      "Idle scheduling failed",
    ),
  interactionPolicies,
);
const taskScheduler = new TaskScheduler(tasks, workflowEngine, () =>
  application.log.error(
    { code: "TASK_SCHEDULER_FAILED" },
    "Task scheduling failed",
  ),
);
memeDelivery.setIdleSendGuard(async (id) => {
  const event = (await workflowRepository.getExecution(id))?.triggerEvent;
  return isScheduledTaskEvent(event)
    ? "scheduled-manual-redelivery-not-supported"
    : idleScheduler.guardExecution(id);
});
const application = buildApplication(config, repository, {
  networkSettings,
  auth: authService,
  memes: memeService,
  plugins,
  memeDelivery,
  imageDelivery,
  memory: memoryService,
  // Answer webhooks after archiving; automation runs in the background.
  inboundAutomation: {
    store: new PendingAutomationStore(memoryService.repository.pool),
  },
  messageReconcile: {
    mode: config.blueBubblesReconcileMode,
    source: new BlueBubblesRestMessageSource(() =>
      blueBubblesSettings.resolve(),
    ),
    store: new PostgresReconcileStore(memoryService.repository.pool),
  },
  dataRetention: new DataRetentionSettingsRepository(
    memoryService.repository.pool,
  ),
  botIdentity,
  invites: inviteService,
  interactionPolicies,
  ai: {
    repository: aiRepository,
    management: aiManagement,
    searchTool: webSearchTool,
    searchSettings: webSearchSettings,
    agentSettings,
    imageInputSettings,
    rawRequestStore: aiRawRequestStore,
    contextSettings,
  },
  workflow: {
    repository: workflowRepository,
    engine: workflowEngine,
    idleScheduler,
    tasks,
    taskScheduler,
    dispatcher: workflowDispatcher,
    contextState: conversationContext,
    conversationContext,
  },
  dataExport: {
    repository: dataExportRepository,
    service: new DataExportService(dataExportRepository),
  },
  speech: {
    providers: asrProviders,
    transcripts: transcriptRepository,
    audioDownloader: speechAudioDownloader,
  },
  roleMemory: {
    service: roleMemoryService,
    scheduler: roleMemoryScheduler,
  },
  blueBubbles: {
    settings: blueBubblesSettings,
    linkPreviewEnricher,
    revisions: new MessageRevisionService(
      createPostgresPool(config.databaseUrl, 2, config.databaseQueryTimeoutMs),
      new ManagedMessageDetailClient(blueBubblesSettings),
    ),
  },
  ...(messageRetention === undefined ? {} : { messageRetention }),
  imageSummary: {
    scheduler: imageSummaryWorker,
    worker: imageSummaryWorker,
    repository: imageSummaryRepository,
    imageInput: nativeImageInput,
  },
});

// Bounded cleanup of derived and diagnostic data (every 10 minutes).
const housekeeping = new DataHousekeeping(
  memoryService.repository.pool,
  (results) => application.log.info({ results }, "Data housekeeping"),
  undefined,
  [
    {
      // Replaced embedding generations expire after their retention days.
      step: "retired-memory-generations",
      run: async () =>
        (await memoryService.repository.ready())
          ? (await memoryService.repository.purgeRetired(false)).chunks
          : 0,
    },
  ],
);

const shutdown = async (signal: string) => {
  application.log.info({ signal }, "Shutting down BubblePilot");
  await housekeeping.stop();
  roleMemoryScheduler.stop();
  await taskScheduler.close();
  await idleScheduler.close();
  await application.close();
  await startupRecovery.close();
  process.exitCode = 0;
};

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  application.log.info(
    { startupRecovery: startupReport },
    "Workflow startup recovery completed",
  );
  botIdentity.start();
  await application.listen({ host: config.host, port: config.port });
  idleScheduler.start();
  taskScheduler.start();
  roleMemoryScheduler.start();
  housekeeping.start();
} catch (error) {
  application.log.fatal({ err: error }, "BubblePilot failed to start");
  await application.close();
  await startupRecovery.close();
  process.exitCode = 1;
}

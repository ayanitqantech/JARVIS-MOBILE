export type ProviderId = "groq" | "openai" | "gemini";

export type BuiltInProviderId =
  | "gemini"
  | "openai"
  | "groq"
  | "openrouter"
  | "anthropic"
  | "cloudflare"
  | "deepseek"
  | "xai"
  | "mistral"
  | "together"
  | "fireworks"
  | "huggingface"
  | "pollinations"
  | "elevenlabs"
  | "omniroute"
  | "kilo_gateway"
  | "openai_compatible"
  | "custom_http";

export type ApiProtocolId =
  | "gemini_direct"
  | "gemini_server"
  | "openai_chat"
  | "openai_responses"
  | "openai_images"
  | "anthropic_messages"
  | "openrouter"
  | "cloudflare_workers_ai"
  | "huggingface_inference"
  | "pollinations"
  | "elevenlabs_tts"
  | "custom_http";

export type UniversalCapabilityKey =
  | "chat"
  | "reasoning"
  | "image_generation"
  | "vision"
  | "stt"
  | "tts"
  | "video"
  | "embeddings";

export type VoiceProviderId = "device" | "gemini" | "elevenlabs" | "openai";

export type ImageGenSlotId =
  | "gemini_image_primary"
  | "gemini_image_fallback_1"
  | "gemini_image_fallback_2";

export type QuotaSlotId =
  | ProviderId
  | ImageGenSlotId
  | "cloudflare_image"
  | "voice_gemini"
  | "voice_elevenlabs"
  | "voice_openai"
  | "voice_device"
  | (string & {});

export type ImageProviderId =
  | "google_gemini"
  | "cloudflare"
  | "openrouter"
  | "openai"
  | "together"
  | "fireworks"
  | "huggingface"
  | "pollinations"
  | "custom_http";

export type ImageQualityTier = "fast" | "balanced" | "high";

export type CloudflareAuthMode =
  | "server_proxy"
  | "byok_keystore"
  | "custom_worker";

export interface ImageModelSpec {
  id: string;
  providerId: ImageProviderId;
  displayName: string;
  tier: "lightweight" | "capable";
  recommended?: boolean;
  capabilities: {
    textToImage: boolean;
    imageToImage: boolean;
    imageEditing: boolean;
    multiTurnSession: boolean;
  };
  supportedAspectRatios: ImageAspectRatio[];
  supportedQualities: ImageQualityTier[];
  pricingNote: string;
  authRequirement: string;
}

export type KeystoreEntryStatus =
  | "ok"
  | "missing"
  | "corrupted"
  | "key_invalidated"
  | "decryption_failed";

export type KeyStorageMode =
  | "android_keystore"
  | "ios_keychain"
  | "session_memory";

export type ProviderKeyStorageMode = KeyStorageMode | "server_managed";

export interface KeystoreDiagnosticsReport {
  storageMode: KeyStorageMode;
  keystoreReady: boolean;
  totalEntries: number;
  healthyCount: number;
  corruptedKeys: string[];
  keyInvalidatedKeys: string[];
  persistentStateBytes: number;
  storageLocation: string;
  corruptedSlotsDetected: string[];
}

export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "up_to_date"
  | "update_available"
  | "downloading"
  | "verifying"
  | "ready_to_install"
  | "awaiting_permission"
  | "awaiting_confirmation"
  | "installing"
  | "cancelled"
  | "error";

export interface AppUpdateManifest {
  packageName: string;
  versionCode: number;
  versionName: string;
  apkFileName: string;
  apkDownloadUrl: string;
  sha256: string;
  fileSizeBytes?: number;
  releaseNotes: string;
  publishedAt?: string;
  signatureAlgorithm?: string;
  signatureBase64?: string;
  signingCertSha256?: string;
  sourceKind: "manifest" | "github_release";
}

export interface AppUpdateSettings {
  customManifestUrl: string;
  autoCheckOnLaunch: boolean;
  lastCheckedAtMs: number | null;
}

export type AssistantLanguage = "en" | "bn" | "bilingual";

export type AuthScreen =
  | "welcome"
  | "login"
  | "signup"
  | "forgot_password";

export type MobileScreen =
  | "chat"
  | "voice"
  | "settings"
  | "profile"
  | "about"
  | "privacy"
  | "terms"
  | "upgrade";

export type SettingsSection =
  | "main"
  | "ai_provider"
  | "knowledge_search"
  | "image_file_apis"
  | "voice"
  | "memory"
  | "personalization"
  | "neural"
  | "backup"
  | "updates"
  | "appearance"
  | "history"
  | "privacy";

export interface PublicProviderView {
  providerId: ProviderId;
  name: string;
  hasApiKey: boolean;
  keySource: "local_keystore" | "session_memory" | "server_env" | "none";
  storageMode: ProviderKeyStorageMode;
  maskedKey: string;
  customEndpoint: string;
  supportsCustomEndpoint: boolean;
  connectionStatus: "connected" | "configured" | "missing_key" | "error";
  lastStatusMessage: string;
}

export interface VoiceProfile {
  id: string;
  name: string;
  tone: string;
  pitch: number;
  rate: number;
  langHint: string;
}

export interface VoiceProviderCapabilities {
  speechRecognition: boolean;
  textToSpeech: boolean;
  realtimeConversation: boolean;
}

export interface VoiceApiSettings {
  providerId: VoiceProviderId;
  voiceOptionId: string;
  speechRate: number;
  fallbackToDevice: boolean;
  preferNativeVoiceModeAudio: boolean;
}

export interface PublicVoiceProviderView {
  providerId: VoiceProviderId;
  name: string;
  requiresApiKey: boolean;
  hasApiKey: boolean;
  maskedKey: string;
  storageMode: ProviderKeyStorageMode;
  capabilities: VoiceProviderCapabilities;
  connectionStatus: "connected" | "configured" | "missing_key" | "error" | "ready";
  lastStatusMessage: string;
  availableVoices: Array<{ id: string; label: string; description?: string }>;
}

export type ImageSlotValidationStatus =
  | "missing_key"
  | "key_authenticated"
  | "image_model_available"
  | "generation_tested"
  | "auth_error"
  | "billing_required"
  | "quota_exhausted"
  | "temporarily_unavailable";

export interface ImageGenSlotConfig {
  slotId: ImageGenSlotId;
  label: string;
  enabled: boolean;
  projectHint: string;
  hasApiKey: boolean;
  maskedKey: string;
  storageMode: ProviderKeyStorageMode;
  connectionStatus: "connected" | "configured" | "missing_key" | "error" | "disabled";
  validationStatus: ImageSlotValidationStatus;
  discoveredImageModels: string[];
  selectedModelTier?: string;
  generationTestedAtMs?: number | null;
  reusedFromChatKey?: boolean;
  lastStatusMessage: string;
  lastSuccessAtMs: number | null;
  lastError: string | null;
  quotaStatus: "ready" | "cooldown" | "auth_required" | "missing_key" | "disabled";
  cooldownUntilMs: number | null;
}

export interface ImageFileSettings {
  visionProviderPreference: "active_chat" | ProviderId | string;
  documentProviderPreference: "active_chat" | ProviderId | string;
  imageGenProvider: ImageProviderId;
  imageGenInstanceId?: string;
  imageGenModelId: string;
  imageGenQuality: ImageQualityTier;
  defaultAspectRatio: ImageAspectRatio;
  allowExplicitImageFallback: boolean;
  strictFreeImageProtection?: boolean;
  userCustomizedImageDefault?: boolean;
  cloudflareAuthMode: CloudflareAuthMode;
  cloudflareAccountId: string;
  cloudflareWorkerUrl: string;
  autoImageGenFallbackOpenAI: boolean;
  maxTempMediaItems: number;
}

export type MemoryCategory =
  | "preference"
  | "fact"
  | "project"
  | "workflow"
  | "instruction"
  | "note";

export interface LocalMemoryItem {
  id: string;
  uid: string;
  category: MemoryCategory;
  content: string;
  keywords: string[];
  source: "explicit" | "auto_suggested";
  pinned: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  expiresAtMs: number | null;
}

export interface MemoryLimitsConfig {
  maxItems: number;
  maxTotalBytes: number;
  defaultTtlDays: number | null;
  autoExtractExplicitCues: boolean;
}

export interface CustomInstructionsProfile {
  personaTone: string;
  responseStyle: string;
  alwaysFollowRules: string;
  avoidRules: string;
  includeInChat: boolean;
  includeInVoice: boolean;
  updatedAtMs: number;
}

export type SignOutRetentionPolicy =
  | "preserve_uid_vault"
  | "wipe_local_on_signout";

export interface NeuralSettings {
  enableProviderFallback: boolean;
  enablePrivacyRedaction: boolean;
  maxContextTurns: number;
  maxRetrievedMemories: number;
  includeMemoryInChat: boolean;
  includeMemoryInVoice: boolean;
  signOutRetentionPolicy: SignOutRetentionPolicy;
}

export type QuotaAvailability =
  | "ready"
  | "cooldown"
  | "auth_required"
  | "disabled"
  | "missing_key";

export interface QuotaSlotState {
  slotId: QuotaSlotId;
  requestCount: number;
  successCount: number;
  failureCount: number;
  rateLimitCount: number;
  lastUsedAtMs: number | null;
  lastSuccessAtMs: number | null;
  lastErrorAtMs: number | null;
  lastErrorMessage: string | null;
  lastErrorType:
    | "auth"
    | "quota"
    | "model"
    | "network"
    | "unsupported"
    | "other"
    | null;
  cooldownUntilMs: number | null;
  needsAttention: boolean;
  rateLimitHeaders: Record<string, string> | null;
  availability: QuotaAvailability;
}

export type RequestCapability =
  | "text_chat"
  | "reasoning"
  | "vision"
  | "image_generation"
  | "document_analysis"
  | "tts"
  | "stt"
  | "video"
  | "embeddings";

export type ImageAspectRatio = "1:1" | "3:4" | "4:3" | "9:16" | "16:9";

export type RequestClassificationType =
  | "chat"
  | "vision_analysis"
  | "image_generation"
  | "image_editing"
  | "document_analysis"
  | "device_action_request";

export interface NeuralExecutionTrace {
  id: string;
  timestampMs: number;
  classification: RequestClassificationType;
  requiredCapability: RequestCapability;
  selectedProvider: string;
  selectedModel: string;
  slotUsed?: string;
  memoriesInjected: number;
  historyTurnsSent: number;
  redactionCount: number;
  fallbackTriggered: boolean;
  outcome: "success" | "blocked" | "error";
  note: string;
}

export interface ChatAttachment {
  id: string;
  kind: "image" | "document";
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** Base64 data (no data: prefix) for images and PDFs */
  base64Data?: string;
  /** Preview data URL for local rendering only */
  previewDataUrl?: string;
  /** Extracted UTF-8 text content for text/markdown/json/csv/code files */
  extractedText?: string;
  /** Local mediaStore ID for reloading attachment context across turns/restarts */
  storageId?: string;
}

export interface GeneratedMediaItem {
  id: string;
  kind: "image";
  mimeType: string;
  dataUrl: string;
  promptSummary: string;
  createdAtMs: number;
  slotId: string;
  modelId?: string;
  interactionId?: string;
  threadId?: string;
  messageId?: string;
  mode?: "generate" | "edit" | "variation";
  aspectRatio?: ImageAspectRatio;
}

export type ThemeMode = "light" | "dark" | "system";
export type AccentColorPreset = "indigo" | "blue" | "teal" | "emerald" | "violet";

export interface AssistantSettings {
  userName: string;
  activeProvider: ProviderId;
  maxMemoryFragments: number;
  personalization: string;
  language: AssistantLanguage;
  voiceId: string;
  autoSpeakInChat: boolean;
  saveChatHistory: boolean;
  appearanceTheme: ThemeMode | "midnight" | "obsidian";
  accentColor?: AccentColorPreset;
  useRingEmblem: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  error?: boolean;
  attachments?: Array<{
    id: string;
    kind: "image" | "document";
    name: string;
    mimeType: string;
    sizeBytes: number;
    previewDataUrl?: string;
    base64Data?: string;
    storageId?: string;
  }>;
  generatedImage?: {
    id: string;
    mimeType: string;
    dataUrl: string;
    promptSummary: string;
    slotUsed: string;
    modelId?: string;
    interactionId?: string;
    mode?: "generate" | "edit" | "variation";
    aspectRatio?: ImageAspectRatio;
  };
  generatedImages?: Array<{
    id: string;
    mimeType: string;
    dataUrl: string;
    promptSummary: string;
    slotUsed: string;
    modelId?: string;
    interactionId?: string;
    mode?: "generate" | "edit" | "variation";
    aspectRatio?: ImageAspectRatio;
  }>;
  neuralMeta?: {
    providerLabel: string;
    modelId?: string;
    capability: RequestCapability;
    memoriesUsed: number;
    fallbackUsed?: boolean;
  };
  /** Local-only structured Agent metadata persisted in SQLite `meta_json` / IndexedDB. Never sent to Firestore. */
  agentMeta?: import("../services/agents/resultFormatter").AgentMetaJsonPayload;
}

export interface ConversationThread {
  id: string;
  title: string;
  updatedAtMs: number;
}

export interface AuthenticatedUser {
  uid: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  isAnonymous: boolean;
}

export interface StorageUsageReport {
  uid: string;
  memoriesBytes: number;
  memoriesCount: number;
  instructionsBytes: number;
  preferencesAndQuotaBytes: number;
  modelCacheBytes: number;
  backupMetadataBytes: number;
  tempMediaBytes: number;
  tempMediaCount: number;
  totalBytes: number;
}

export interface BackupMetadataRecord {
  backupId: string;
  destination: "google_drive" | "local_file" | "personal_pc";
  fileName: string;
  createdAtMs: number;
  formatVersion: number;
  ownerUid: string;
  contentHash: string;
  sizeBytes: number;
  memoryCount: number;
}

export interface CapabilitySupportFlags {
  chat: boolean;
  reasoning: boolean;
  image_generation: boolean;
  image_understanding?: boolean;
  image_editing?: boolean;
  vision: boolean;
  stt: boolean;
  tts: boolean;
  realtime_voice?: boolean;
  video: boolean;
  embeddings: boolean;
  document_analysis?: boolean;
  streaming?: boolean;
}

export interface UniversalModelRecord {
  id: string;
  displayName: string;
  providerType: BuiltInProviderId;
  providerInstanceId?: string;
  description?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities: CapabilitySupportFlags;
  pricingTier: "free" | "server" | "paid" | "unknown";
  pricingSummary?: string;
  promptPricePer1M?: string;
  completionPricePer1M?: string;
  imagePrice?: string;
  inputModalities?: string[];
  outputModalities?: string[];
  supportedProtocols?: ApiProtocolId[];
  discovered?: boolean;
  source?: "discovered" | "cached" | "template";
  isAvailable?: boolean;
}

export interface ModelCatalogCacheEntry {
  fetchedAtMs: number;
  expiresAtMs?: number;
  endpoint?: string;
  credentialFingerprint?: string;
  addedModelIds?: string[];
  removedModelIds?: string[];
  lastError?: string | null;
  models: UniversalModelRecord[];
}

export interface ProviderApiKeySlot {
  slotId: string;
  label: string;
  enabled: boolean;
  priority: number;
  hasKey: boolean;
  maskedKey: string;
  storageMode: ProviderKeyStorageMode;
  lastStatus?: "untested" | "connected" | "auth_error" | "quota_exhausted" | "error";
  lastErrorMessage?: string;
  lastTestedAtMs?: number | null;
  cooldownUntilMs?: number | null;
}

export interface CustomHttpProtocolConfig {
  endpointUrl: string;
  method: "POST" | "GET";
  authType: "bearer" | "header" | "query" | "none";
  authHeaderName?: string;
  authQueryParam?: string;
  extraHeaders?: Record<string, string>;
  requestTemplateJson: string;
  responseKind: "text_json" | "image_json" | "image_binary" | "sse_openai";
  responseTextPath?: string;
  responseImagePath?: string;
  modelsEndpointUrl?: string;
}

export interface ProviderCreditsSummary {
  totalCredits?: number;
  totalUsage?: number;
  remainingCredits?: number;
  label?: string;
  isFreeTier?: boolean;
  checkedAtMs?: number;
}

export interface UniversalProviderInstance {
  instanceId: string;
  providerType: BuiltInProviderId;
  displayName: string;
  enabled: boolean;
  protocol: ApiProtocolId;
  baseUrl: string;
  accountId?: string;
  requiresApiKey: boolean;
  serverManaged?: boolean;
  capabilities: CapabilitySupportFlags;
  keySlots: ProviderApiKeySlot[];
  activeSlotId: string;
  discoveredModels: UniversalModelRecord[];
  lastModelRefreshMs: number | null;
  selectedModelId?: string;
  creditsSummary?: ProviderCreditsSummary;
  connectionStatus:
    | "connected"
    | "configured"
    | "missing_key"
    | "error"
    | "server_ready";
  lastStatusMessage: string;
  customHttp?: CustomHttpProtocolConfig;
  customKeyUrl?: string;
  allowLocalHttp?: boolean;
  priority?: number;
  builtIn?: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CapabilityDefaultBinding {
  providerInstanceId: string;
  modelId: string;
  protocol?: ApiProtocolId;
  allowFallback: boolean;
  strictFreeOnly?: boolean;
}

export type CapabilityDefaultsMap = Record<
  UniversalCapabilityKey,
  CapabilityDefaultBinding
>;

export interface UniversalProviderTemplate {
  providerType: BuiltInProviderId;
  displayName: string;
  description: string;
  defaultProtocol: ApiProtocolId;
  supportedProtocols: ApiProtocolId[];
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  serverManaged?: boolean;
  requiresAccountId?: boolean;
  keyPlaceholder: string;
  docsUrl: string;
  pricingNote: string;
  capabilities: CapabilitySupportFlags;
  curatedModels: UniversalModelRecord[];
}

export interface CredentialMigrationConflict {
  id: string;
  sourceSlot: string;
  targetInstanceId: string;
  targetSlotId: string;
  maskedLegacyKey: string;
  maskedCanonicalKey: string;
  detectedAtMs: number;
  resolved: boolean;
  resolution?: "kept_canonical" | "imported_secondary" | "replaced_primary";
}

export interface ProviderMigrationDiagnostics {
  lastRunAtMs: number;
  migratedSources: string[];
  duplicateInstancesMerged: Array<{
    fromId: string;
    intoId: string;
    displayName: string;
    mergedAtMs: number;
  }>;
  conflicts: CredentialMigrationConflict[];
}

export type AiExecutionMode = "managed" | "personal";

export type ManagedSlotHealthStatus =
  | "healthy"
  | "invalid"
  | "forbidden"
  | "rate_limited"
  | "cooldown"
  | "error";

export interface OfficialCompanyIdentity {
  creator: string;
  founderAndCeo: string;
  company: string;
  product: string;
  project: string;
  attribution: string;
}

export interface ProviderLimitPolicy {
  enabled: boolean;
  requestsPerMinute: number;
  dailyRequestsSoftCap: number;
  maxCompletionTokens: number;
  notes: string;
}

export interface MaintenanceConfig {
  enabled: boolean;
  message: string;
}

export interface AppUpdateInfoConfig {
  latestVersion: string;
  minSupportedVersion: string;
  releaseNotes: string;
  downloadUrl: string;
}

export interface ManagedUsageLimitsConfig {
  dailyRequests: number;
  monthlyRequests?: number;
  perChatRequests: number;
  maxInputChars: number;
  maxOutputChars: number;
  dailyTotalChars: number;
  monthlyTotalChars?: number;
  cooldownMs: number;
  requestsPerMinute?: number;
  modelsRequestsPerMinute?: number;
  maxMessages?: number;
  maxCompletionTokens?: number;
}

export interface RetentionPolicyConfig {
  chatHistoryDays: number;
  documentsDays: number;
  attachmentsDays: number;
  generatedMediaDays: number;
  minRetentionDays: number;
  maxRetentionDays: number;
}

export interface CloudStoragePolicyConfig {
  cloudMetadataEnabled: boolean;
  binaryStorageMode: "local_only";
  syncEnabled: boolean;
  syncIntervalMinutes: number;
  syncBatchSize: number;
  maxAttachmentSizeBytes: number;
  maxDocumentMetadataCount: number;
}

export interface CloudDocumentMetadataRecord {
  id: string;
  ownerId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: "document" | "attachment" | "generated_media" | "temp_upload";
  storageBackend: "local_only";
  retentionDays: number;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs: number;
  version: number;
  cleanupStatus: "active" | "expired" | "deleted";
  sha256?: string;
}

export interface UserAutomationRecord {
  id: string;
  ownerId: string;
  name: string;
  trigger: string;
  actionSummary: string;
  enabled: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  version: number;
}

export type CloudSyncStateKind = "idle" | "syncing" | "synced" | "offline" | "error";

export interface CloudSyncStatusSnapshot {
  state: CloudSyncStateKind;
  enabled: boolean;
  lastSyncedAtMs: number | null;
  lastRestoreAtMs: number | null;
  lastCleanupAtMs: number | null;
  pendingOperations: number;
  expiredRemovedCount: number;
  lastError: string | null;
}

export interface AccountDeletionReport {
  uid: string;
  startedAtMs: number;
  completedAtMs: number;
  deletedCloudCollections: Record<string, number>;
  failedSteps: Array<{ step: string; reason: string }>;
  localWiped: boolean;
  authDeleted: boolean;
  requiresRecentLogin: boolean;
  ok: boolean;
}

export interface PublicPlatformConfig {
  schemaVersion: 1;
  identity: OfficialCompanyIdentity;
  models: {
    defaultModel: string;
    fallbackModel: string;
  };
  quotas: {
    user: ManagedUsageLimitsConfig;
    admin?: ManagedUsageLimitsConfig;
  };
  retention?: RetentionPolicyConfig;
  storage?: CloudStoragePolicyConfig;
  maintenance: MaintenanceConfig;
  appUpdate: AppUpdateInfoConfig;
  isAdmin?: boolean;
  upstreamNotice?: string;
  updatedAt?: string | null;
}

export interface ManagedUsageSnapshot {
  dateKey: string;
  monthKey?: string;
  totalRequests: number;
  monthlyRequests?: number;
  successfulRequests: number;
  failedRequests: number;
  inputChars: number;
  outputChars: number;
  totalChars: number;
  monthlyChars?: number;
  perChatRequests: Record<string, number>;
  lastRequestAtMs: number | null;
}

export interface PersonalUsageSnapshot {
  dateKey: string;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  inputChars: number;
  outputChars: number;
  totalChars: number;
  lastRequestAtMs: number | null;
}

export interface ManagedPublicStatus {
  mode: "managed";
  available: boolean;
  status: "ready" | "unconfigured" | "cooldown" | "limit_reached" | "degraded" | "maintenance";
  statusMessage: string;
  limits: ManagedUsageLimitsConfig;
  usage: ManagedUsageSnapshot;
  remainingDailyRequests: number;
  remainingMonthlyRequests?: number;
  remainingDailyChars: number;
  remainingMonthlyChars?: number;
  cooldownRemainingMs: number;
  isAdminTier?: boolean;
  note: string;
}

export type ProviderId = "groq" | "openai" | "gemini";

export type VoiceProviderId = "device" | "gemini" | "elevenlabs" | "openai";

export type ImageGenSlotId =
  | "gemini_image_primary"
  | "gemini_image_fallback_1"
  | "gemini_image_fallback_2";

export type QuotaSlotId =
  | ProviderId
  | ImageGenSlotId
  | "voice_gemini"
  | "voice_elevenlabs"
  | "voice_openai"
  | "voice_device";

export type AssistantLanguage = "en" | "bn" | "bilingual";

export type AuthScreen =
  | "welcome"
  | "login"
  | "signup"
  | "forgot_password"
  | "verify_email";

export type MobileScreen =
  | "chat"
  | "voice"
  | "settings"
  | "profile"
  | "about"
  | "upgrade";

export type SettingsSection =
  | "main"
  | "ai_provider"
  | "image_file_apis"
  | "voice"
  | "memory"
  | "personalization"
  | "neural"
  | "backup"
  | "appearance"
  | "history"
  | "privacy";

export interface PublicProviderView {
  providerId: ProviderId;
  name: string;
  hasApiKey: boolean;
  keySource: "local_keystore" | "session_memory" | "none";
  storageMode: "android_keystore" | "session_memory";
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
  storageMode: "android_keystore" | "session_memory";
  capabilities: VoiceProviderCapabilities;
  connectionStatus: "connected" | "configured" | "missing_key" | "error" | "ready";
  lastStatusMessage: string;
  availableVoices: Array<{ id: string; label: string; description?: string }>;
}

export interface ImageGenSlotConfig {
  slotId: ImageGenSlotId;
  label: string;
  enabled: boolean;
  projectHint: string;
  hasApiKey: boolean;
  maskedKey: string;
  storageMode: "android_keystore" | "session_memory";
  connectionStatus: "connected" | "configured" | "missing_key" | "error" | "disabled";
  lastStatusMessage: string;
  lastSuccessAtMs: number | null;
  lastError: string | null;
  quotaStatus: "ready" | "cooldown" | "auth_required" | "missing_key" | "disabled";
  cooldownUntilMs: number | null;
}

export interface ImageFileSettings {
  visionProviderPreference: "active_chat" | ProviderId;
  documentProviderPreference: "active_chat" | ProviderId;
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
  | "vision"
  | "image_generation"
  | "document_analysis"
  | "tts";

export type RequestClassificationType =
  | "chat"
  | "vision_analysis"
  | "image_generation"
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
}

export interface GeneratedMediaItem {
  id: string;
  kind: "image";
  mimeType: string;
  dataUrl: string;
  promptSummary: string;
  createdAtMs: number;
  slotId: string;
}

export interface AssistantSettings {
  userName: string;
  activeProvider: ProviderId;
  maxMemoryFragments: number;
  personalization: string;
  language: AssistantLanguage;
  voiceId: string;
  autoSpeakInChat: boolean;
  saveChatHistory: boolean;
  appearanceTheme: "midnight" | "obsidian";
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
  }>;
  generatedImage?: {
    id: string;
    mimeType: string;
    dataUrl: string;
    promptSummary: string;
    slotUsed: string;
  };
  neuralMeta?: {
    providerLabel: string;
    capability: RequestCapability;
    memoriesUsed: number;
    fallbackUsed?: boolean;
  };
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

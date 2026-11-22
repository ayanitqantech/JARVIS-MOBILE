export type ProviderId = "groq" | "openai" | "gemini";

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
  | "personalization"
  | "voice"
  | "appearance"
  | "history"
  | "privacy";

export interface ProviderModelOption {
  id: string;
  label: string;
  note: string;
}

export interface PublicProviderView {
  providerId: ProviderId;
  name: string;
  hasApiKey: boolean;
  keySource: "local_keystore" | "session_memory" | "none";
  storageMode: "android_keystore" | "session_memory";
  maskedKey: string;
  selectedModel: string;
  supportedModels: ProviderModelOption[];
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

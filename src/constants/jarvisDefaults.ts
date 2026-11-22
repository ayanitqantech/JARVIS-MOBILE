import type {
  AssistantSettings,
  CustomInstructionsProfile,
  ImageFileSettings,
  ImageGenSlotId,
  MemoryLimitsConfig,
  NeuralSettings,
  VoiceApiSettings,
  VoiceProfile,
  VoiceProviderCapabilities,
  VoiceProviderId,
} from "../types/jarvis";

export const APP_NAME = "JARVIS";
export const APP_SUBTITLE = "Your Personal AI Assistant";
export const COMPANY_NAME = "AYANITQAN TECH";
export const COMPANY_ATTRIBUTION = "Developed by AYANITQAN TECH";

export const JARVIS_RING_EMBLEM =
  "/assets/aistudio/rV_mBZzZfNZrKGZTLRcdY7MtvplJk2aX1cNCF2KxBxx4wzge5exEc8cTv6e1RO_r5SZNM1ezxQ_MpajX2dgoW8KpE-AhjzD4wAT_2smlv2h1L4o4nDgWPlT6x92X0qCmxc_7GJgCAdlMz8KRyM6aG2dJxVELzC9ncLnQvLIo3-o_c04620fd.jpg";

export const VOICE_PROFILES: VoiceProfile[] = [
  {
    id: "george",
    name: "George",
    tone: "Warm & measured",
    pitch: 0.92,
    rate: 0.98,
    langHint: "en-GB",
  },
  {
    id: "alice",
    name: "Alice",
    tone: "Clear & articulate",
    pitch: 1.08,
    rate: 1.0,
    langHint: "en-US",
  },
  {
    id: "liam",
    name: "Liam",
    tone: "Crisp & balanced",
    pitch: 1.0,
    rate: 1.04,
    langHint: "en-US",
  },
  {
    id: "lily",
    name: "Lily",
    tone: "Calm & refined",
    pitch: 1.14,
    rate: 0.96,
    langHint: "en-GB",
  },
];

export const DEFAULT_SETTINGS: AssistantSettings = {
  userName: "User",
  activeProvider: "gemini",
  maxMemoryFragments: 12,
  personalization:
    "Give clear, helpful, well-structured answers tailored for quick mobile reading.",
  language: "bilingual",
  voiceId: "liam",
  autoSpeakInChat: false,
  saveChatHistory: true,
  appearanceTheme: "midnight",
  useRingEmblem: false,
};

export const DEFAULT_NEURAL_SETTINGS: NeuralSettings = {
  enableProviderFallback: true,
  enablePrivacyRedaction: true,
  maxContextTurns: 8,
  maxRetrievedMemories: 4,
  includeMemoryInChat: true,
  includeMemoryInVoice: true,
  signOutRetentionPolicy: "preserve_uid_vault",
};

export const DEFAULT_MEMORY_LIMITS: MemoryLimitsConfig = {
  maxItems: 100,
  maxTotalBytes: 128 * 1024,
  defaultTtlDays: null,
  autoExtractExplicitCues: true,
};

export const DEFAULT_CUSTOM_INSTRUCTIONS: CustomInstructionsProfile = {
  personaTone: "Balanced, sharp, respectful mobile assistant",
  responseStyle:
    "Give clear, helpful, well-structured answers tailored for quick mobile reading.",
  alwaysFollowRules: "",
  avoidRules: "",
  includeInChat: true,
  includeInVoice: true,
  updatedAtMs: 0,
};

export const DEFAULT_IMAGE_FILE_SETTINGS: ImageFileSettings = {
  visionProviderPreference: "active_chat",
  documentProviderPreference: "active_chat",
  autoImageGenFallbackOpenAI: false,
  maxTempMediaItems: 8,
};

export const IMAGE_GEN_SLOT_ORDER: ImageGenSlotId[] = [
  "gemini_image_primary",
  "gemini_image_fallback_1",
  "gemini_image_fallback_2",
];

export const IMAGE_GEN_SLOT_LABELS: Record<ImageGenSlotId, string> = {
  gemini_image_primary: "Primary Gemini Image API",
  gemini_image_fallback_1: "Fallback Gemini Image API 1",
  gemini_image_fallback_2: "Fallback Gemini Image API 2",
};

export const DEFAULT_VOICE_API_SETTINGS: VoiceApiSettings = {
  providerId: "device",
  voiceOptionId: "liam",
  speechRate: 1.0,
  fallbackToDevice: true,
  preferNativeVoiceModeAudio: true,
};

export const VOICE_PROVIDER_CATALOG: Record<
  VoiceProviderId,
  {
    id: VoiceProviderId;
    name: string;
    requiresApiKey: boolean;
    keyPlaceholder: string;
    capabilities: VoiceProviderCapabilities;
    defaultVoices: Array<{ id: string; label: string; description?: string }>;
  }
> = {
  device: {
    id: "device",
    name: "Android / Device Speech",
    requiresApiKey: false,
    keyPlaceholder: "",
    capabilities: {
      speechRecognition: true,
      textToSpeech: true,
      realtimeConversation: false,
    },
    defaultVoices: VOICE_PROFILES.map((p) => ({
      id: p.id,
      label: `${p.name} (${p.tone})`,
      description: p.langHint,
    })),
  },
  gemini: {
    id: "gemini",
    name: "Google Gemini Speech (TTS)",
    requiresApiKey: true,
    keyPlaceholder: "AIza...",
    capabilities: {
      speechRecognition: false,
      textToSpeech: true,
      realtimeConversation: true,
    },
    defaultVoices: [
      { id: "Kore", label: "Kore (Clear & articulate)" },
      { id: "Puck", label: "Puck (Warm & expressive)" },
      { id: "Charon", label: "Charon (Deep & steady)" },
      { id: "Fenrir", label: "Fenrir (Bold & crisp)" },
      { id: "Zephyr", label: "Zephyr (Bright & calm)" },
    ],
  },
  elevenlabs: {
    id: "elevenlabs",
    name: "ElevenLabs Speech",
    requiresApiKey: true,
    keyPlaceholder: "sk_...",
    capabilities: {
      speechRecognition: false,
      textToSpeech: true,
      realtimeConversation: false,
    },
    defaultVoices: [
      { id: "EXAVITQu4vr4xnSDxMaL", label: "Sarah (Natural)" },
      { id: "JBFqnCBsd6RMkjVDRZzb", label: "George (Warm)" },
      { id: "TX3LPaxmHKxFdv7VOQHJ", label: "Liam (Crisp)" },
      { id: "pFZP5JQG7iQjIQuC4Bku", label: "Lily (Refined)" },
    ],
  },
  openai: {
    id: "openai",
    name: "OpenAI Speech",
    requiresApiKey: true,
    keyPlaceholder: "sk-...",
    capabilities: {
      speechRecognition: false,
      textToSpeech: true,
      realtimeConversation: false,
    },
    defaultVoices: [
      { id: "alloy", label: "Alloy (Balanced)" },
      { id: "echo", label: "Echo (Warm)" },
      { id: "fable", label: "Fable (Expressive)" },
      { id: "onyx", label: "Onyx (Deep)" },
      { id: "nova", label: "Nova (Bright)" },
      { id: "shimmer", label: "Shimmer (Calm)" },
    ],
  },
};

export const PROMPT_SUGGESTIONS = [
  {
    title: "Explain a concept",
    prompt: "Explain how transformers work in simple, clear terms.",
  },
  {
    title: "Write clean code",
    prompt: "Write a clean Kotlin coroutine retry helper with exponential backoff.",
  },
  {
    title: "Draft a message",
    prompt: "Draft a polite and concise follow-up email for a project update.",
  },
  {
    title: "Brainstorm ideas",
    prompt: "Give me 5 focused productivity habits for deep engineering work.",
  },
];

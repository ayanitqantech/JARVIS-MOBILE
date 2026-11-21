import type { AssistantSettings, VoiceProfile } from "../types/jarvis";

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

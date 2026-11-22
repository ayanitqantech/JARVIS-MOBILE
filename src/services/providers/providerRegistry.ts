import type { ProviderId } from "../../types/jarvis";
import { GeminiProvider } from "./geminiProvider";
import { GroqProvider } from "./groqProvider";
import { OpenAIProvider } from "./openaiProvider";
import type { AIProvider, ProviderMetadata } from "./types";

export const PROVIDER_IDS: ProviderId[] = ["groq", "openai", "gemini"];

export const PROVIDER_CATALOG: Record<ProviderId, ProviderMetadata> = {
  groq: {
    id: "groq",
    name: "Groq",
    keyPlaceholder: "gsk_...",
    supportsCustomEndpoint: true,
  },
  openai: {
    id: "openai",
    name: "OpenAI",
    keyPlaceholder: "sk-...",
    supportsCustomEndpoint: true,
  },
  gemini: {
    id: "gemini",
    name: "Google Gemini",
    keyPlaceholder: "AIza...",
    supportsCustomEndpoint: false,
  },
};

const providerInstances: Record<ProviderId, AIProvider> = {
  groq: new GroqProvider(),
  openai: new OpenAIProvider(),
  gemini: new GeminiProvider(),
};

export function getProviderImplementation(id: ProviderId): AIProvider {
  return providerInstances[id];
}

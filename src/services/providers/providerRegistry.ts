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
    defaultModel: "llama-3.3-70b-versatile",
    keyPlaceholder: "gsk_...",
    supportsCustomEndpoint: true,
    supportedModels: [
      {
        id: "llama-3.3-70b-versatile",
        label: "Llama 3.3 70B Versatile",
        note: "Balanced reasoning & speed",
      },
      {
        id: "llama-3.1-8b-instant",
        label: "Llama 3.1 8B Instant",
        note: "Ultra-low latency",
      },
    ],
  },
  openai: {
    id: "openai",
    name: "OpenAI",
    defaultModel: "gpt-4o-mini",
    keyPlaceholder: "sk-...",
    supportsCustomEndpoint: true,
    supportedModels: [
      {
        id: "gpt-4o-mini",
        label: "GPT-4o mini",
        note: "Fast & cost-efficient",
      },
      {
        id: "gpt-4o",
        label: "GPT-4o",
        note: "Flagship general intelligence",
      },
    ],
  },
  gemini: {
    id: "gemini",
    name: "Google Gemini",
    defaultModel: "gemini-3.1-flash-lite",
    keyPlaceholder: "AIza...",
    supportsCustomEndpoint: false,
    supportedModels: [
      {
        id: "gemini-3.1-flash-lite",
        label: "Gemini 3.1 Flash Lite",
        note: "Fast & lightweight",
      },
      {
        id: "gemini-4-hydrogen",
        label: "Gemini 4 Hydrogen",
        note: "Next-gen balanced reasoning",
      },
    ],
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

export function isSupportedModel(providerId: ProviderId, modelId: string): boolean {
  return PROVIDER_CATALOG[providerId].supportedModels.some(
    (m) => m.id === modelId
  );
}

export function resolveModelForProvider(
  providerId: ProviderId,
  candidateModel?: string
): string {
  if (candidateModel && isSupportedModel(providerId, candidateModel)) {
    return candidateModel;
  }
  return PROVIDER_CATALOG[providerId].defaultModel;
}

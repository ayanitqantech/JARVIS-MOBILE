import type { ProviderId, ProviderModelOption } from "../../types/jarvis";

export type ThinkingDepth = "LOW" | "MEDIUM" | "HIGH";

export interface ProviderConfiguration {
  providerId: ProviderId;
  apiKey: string;
  model: string;
  customEndpoint?: string;
  thinkingLevel?: ThinkingDepth;
  fallbackEnabled?: boolean;
}

export interface ProviderChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface PersonalizationPayload {
  userName: string;
  language: "en" | "bn" | "bilingual";
  customInstructions: string;
  voiceMode: boolean;
}

export interface AIResponse {
  reply: string;
  providerId: ProviderId;
  modelUsed: string;
  fallbackUsed: boolean;
}

export interface ConnectionTestResult {
  ok: boolean;
  status: "connected" | "error" | "missing_key";
  latencyMs: number;
  message: string;
}

export interface ProviderMetadata {
  id: ProviderId;
  name: string;
  defaultModel: string;
  supportedModels: ProviderModelOption[];
  keyPlaceholder: string;
  supportsCustomEndpoint: boolean;
}

export interface AIProvider {
  readonly id: ProviderId;
  readonly name: string;
  generateResponse(
    messages: ProviderChatMessage[],
    systemInstruction: string,
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<AIResponse>;
  testConnection(
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<ConnectionTestResult>;
}

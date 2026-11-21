export type ProviderId = "groq" | "openai" | "gemini";

export type ThinkingDepth = "LOW" | "MEDIUM" | "HIGH";

export interface ProviderModelOption {
  id: string;
  label: string;
  note: string;
}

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

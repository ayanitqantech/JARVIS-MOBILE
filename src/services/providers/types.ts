import type { ProviderId } from "../../types/jarvis";

export type ThinkingDepth = "LOW" | "MEDIUM" | "HIGH";

export interface ProviderConfiguration {
  providerId: ProviderId;
  apiKey: string;
  customEndpoint?: string;
  thinkingLevel?: ThinkingDepth;
  /** Non-secret scope identifier (e.g., user UID) for isolating local model metadata cache */
  cacheScope?: string;
}

export interface DiscoveredModel {
  id: string;
  displayName?: string;
  description?: string;
  ownedBy?: string;
  createdAt?: number;
  active?: boolean;
  contextWindow?: number;
  outputTokenLimit?: number;
  supportedActions?: string[];
  supportsThinking?: boolean;
  compatible: boolean;
  priorityScore: number;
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
}

export interface KeyValidationResult {
  ok: boolean;
  status: "connected" | "error" | "missing_key";
  latencyMs: number;
  message: string;
  models: DiscoveredModel[];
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
  keyPlaceholder: string;
  supportsCustomEndpoint: boolean;
}

export interface AIProvider {
  readonly id: ProviderId;
  readonly name: string;
  discoverModels(
    configuration: ProviderConfiguration,
    options?: { forceRefresh?: boolean; signal?: AbortSignal }
  ): Promise<DiscoveredModel[]>;
  selectCompatibleModel(
    models: DiscoveredModel[],
    excludedModelIds?: ReadonlySet<string>
  ): DiscoveredModel | null;
  validateApiKey(
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<KeyValidationResult>;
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

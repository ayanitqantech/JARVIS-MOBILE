import type { ProviderId, RequestCapability } from "../../types/jarvis";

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
  supportsVision?: boolean;
  supportsDocuments?: boolean;
  supportsImageGeneration?: boolean;
  compatible: boolean;
  priorityScore: number;
}

export interface ProviderAttachmentInput {
  kind: "image" | "document";
  name: string;
  mimeType: string;
  base64Data?: string;
  extractedText?: string;
}

export interface ProviderChatMessage {
  role: "user" | "assistant";
  content: string;
  attachments?: ProviderAttachmentInput[];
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
  modelId?: string;
  rateLimitHeaders?: Record<string, string> | null;
}

export class ProviderRequestError extends Error {
  readonly errorType:
    | "auth"
    | "quota"
    | "model"
    | "network"
    | "unsupported"
    | "other";
  readonly statusCode?: number;
  readonly retryAfterHeader?: string | null;
  readonly rateLimitHeaders?: Record<string, string> | null;

  constructor(
    message: string,
    meta: {
      errorType:
        | "auth"
        | "quota"
        | "model"
        | "network"
        | "unsupported"
        | "other";
      statusCode?: number;
      retryAfterHeader?: string | null;
      rateLimitHeaders?: Record<string, string> | null;
    }
  ) {
    super(message);
    this.name = "ProviderRequestError";
    this.errorType = meta.errorType;
    this.statusCode = meta.statusCode;
    this.retryAfterHeader = meta.retryAfterHeader;
    this.rateLimitHeaders = meta.rateLimitHeaders;
  }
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

export interface GenerateResponseOptions {
  requiredCapability?: RequestCapability;
  preferredModelId?: string;
  onStreamText?: (accumulatedText: string, deltaText: string) => void;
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
    excludedModelIds?: ReadonlySet<string>,
    requiredCapability?: RequestCapability
  ): DiscoveredModel | null;
  validateApiKey(
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<KeyValidationResult>;
  generateResponse(
    messages: ProviderChatMessage[],
    systemInstruction: string,
    configuration: ProviderConfiguration,
    signal?: AbortSignal,
    options?: GenerateResponseOptions
  ): Promise<AIResponse>;
  testConnection(
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<ConnectionTestResult>;
}

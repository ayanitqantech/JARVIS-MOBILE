import type { RequestCapability } from "../../types/jarvis";
import {
  discoverDirectGeminiModels,
  executeDirectGeminiChat,
} from "./adapters/geminiDirectAdapter";
import { getCachedModels, setCachedModels } from "./modelCache";
import { selectBestCompatibleModel } from "./systemPromptBuilder";
import {
  ProviderRequestError,
  type AIProvider,
  type AIResponse,
  type ConnectionTestResult,
  type DiscoveredModel,
  type GenerateResponseOptions,
  type KeyValidationResult,
  type ProviderChatMessage,
  type ProviderConfiguration,
} from "./types";

export class GeminiProvider implements AIProvider {
  readonly id = "gemini" as const;
  readonly name = "Google Gemini";

  async discoverModels(
    configuration: ProviderConfiguration,
    options?: { forceRefresh?: boolean; signal?: AbortSignal }
  ): Promise<DiscoveredModel[]> {
    if (!options?.forceRefresh) {
      const cached = getCachedModels({
        cacheScope: configuration.cacheScope,
        providerId: this.id,
      });
      if (cached) return cached;
    }

    const records = await discoverDirectGeminiModels({
      baseUrl: configuration.customEndpoint,
      apiKey: configuration.apiKey,
      signal: options?.signal,
    });

    const discovered: DiscoveredModel[] = records.map((r, idx) => ({
      id: r.id,
      displayName: r.displayName,
      description: r.description,
      contextWindow: r.contextWindow,
      outputTokenLimit: r.maxOutputTokens,
      supportsThinking: r.capabilities.reasoning,
      supportsVision: r.capabilities.vision,
      supportsDocuments: r.capabilities.document_analysis,
      supportsImageGeneration: r.capabilities.image_generation,
      compatible: r.capabilities.chat,
      priorityScore: Math.max(10, 100 - idx),
    }));

    if (discovered.length > 0) {
      setCachedModels({
        cacheScope: configuration.cacheScope,
        providerId: this.id,
        models: discovered,
      });
    }

    return discovered;
  }

  selectCompatibleModel(
    models: DiscoveredModel[],
    excludedModelIds?: ReadonlySet<string>,
    requiredCapability?: RequestCapability
  ): DiscoveredModel | null {
    const filtered = models.filter((m) => {
      if (!m.compatible) return false;
      if (requiredCapability === "vision") return m.supportsVision !== false;
      if (requiredCapability === "document_analysis") {
        return m.supportsDocuments !== false;
      }
      return true;
    });
    return selectBestCompatibleModel(filtered, excludedModelIds);
  }

  async validateApiKey(
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<KeyValidationResult> {
    const start = Date.now();
    if (!configuration.apiKey.trim()) {
      return {
        ok: false,
        status: "missing_key",
        latencyMs: 0,
        message: "Enter your Google Gemini API key from Google AI Studio.",
        models: [],
      };
    }
    try {
      const models = await this.discoverModels(configuration, {
        forceRefresh: true,
        signal,
      });
      const compatible = models.filter((m) => m.compatible);
      if (compatible.length === 0) {
        return {
          ok: false,
          status: "error",
          latencyMs: Date.now() - start,
          message:
            "Gemini key connected, but no compatible chat models were returned.",
          models,
        };
      }
      return {
        ok: true,
        status: "connected",
        latencyMs: Date.now() - start,
        message: `Connected to Google Gemini (${compatible.length} models available).`,
        models,
      };
    } catch (err) {
      return {
        ok: false,
        status:
          err instanceof ProviderRequestError && err.statusCode === 401
            ? "error"
            : "error",
        latencyMs: Date.now() - start,
        message:
          err instanceof Error
            ? err.message
            : "Google Gemini API key validation failed.",
        models: [],
      };
    }
  }

  async generateResponse(
    messages: ProviderChatMessage[],
    systemInstruction: string,
    configuration: ProviderConfiguration,
    signal?: AbortSignal,
    options?: GenerateResponseOptions
  ): Promise<AIResponse> {
    let modelId = (options?.preferredModelId || "").trim();
    if (!modelId) {
      const discovered = await discoverDirectGeminiModels({
        baseUrl: configuration.customEndpoint,
        apiKey: configuration.apiKey,
        signal,
      });
      const picked = discovered.find((m) =>
        options?.requiredCapability === "vision"
          ? m.capabilities.vision
          : options?.requiredCapability === "reasoning"
            ? m.capabilities.reasoning || m.capabilities.chat
            : m.capabilities.chat
      );
      modelId = picked?.id || "";
    }
    if (!modelId) {
      throw new ProviderRequestError(
        "No compatible Google Gemini model was discovered for this API key.",
        { errorType: "model", statusCode: 404 }
      );
    }
    const result = await executeDirectGeminiChat({
      baseUrl: configuration.customEndpoint,
      apiKey: configuration.apiKey,
      modelId,
      messages,
      systemInstruction,
      thinkingLevel: configuration.thinkingLevel || "MEDIUM",
      signal,
      options,
    });
    return {
      reply: result.reply,
      providerId: "gemini",
      modelId: result.modelId,
      rateLimitHeaders: result.rateLimitHeaders,
    };
  }

  async testConnection(
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<ConnectionTestResult> {
    const res = await this.validateApiKey(configuration, signal);
    return {
      ok: res.ok,
      status: res.status,
      latencyMs: res.latencyMs,
      message: res.message,
    };
  }
}

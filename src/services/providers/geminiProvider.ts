import {
  GoogleGenAI,
  ThinkingLevel,
  type GenerateContentResponse,
  type Model as GeminiApiModel,
} from "@google/genai";
import { getCachedModels, setCachedModels } from "./modelCache";
import {
  combineAbortSignals,
  extractCleanErrorMessage,
  parseVersionScore,
  selectBestCompatibleModel,
} from "./systemPromptBuilder";
import type {
  AIProvider,
  AIResponse,
  ConnectionTestResult,
  DiscoveredModel,
  KeyValidationResult,
  ProviderChatMessage,
  ProviderConfiguration,
  ThinkingDepth,
} from "./types";

const INCOMPATIBLE_GEMINI_TOKENS = [
  "embed",
  "aqa",
  "imagen",
  "veo",
  "lyria",
  "tts",
  "transcribe",
  "-live",
  "live-",
  "image",
  "audio",
  "robotics",
  "computer-use",
  "deep-research",
  "genie",
  "decision",
  "nano-banana",
];

function mapThinkingLevel(level?: ThinkingDepth): ThinkingLevel {
  if (level === "LOW") return ThinkingLevel.LOW;
  if (level === "HIGH") return ThinkingLevel.HIGH;
  return ThinkingLevel.MEDIUM;
}

function normalizeGeminiModelId(rawName: string | undefined): string {
  return (rawName || "").replace(/^models\//, "").trim();
}

function classifyGeminiModel(raw: GeminiApiModel): DiscoveredModel | null {
  const id = normalizeGeminiModelId(raw.name);
  if (!id) return null;

  const lower = id.toLowerCase();
  const supportedActions = Array.isArray(raw.supportedActions)
    ? raw.supportedActions
    : [];

  const supportsGenerateContent =
    supportedActions.length === 0 ||
    supportedActions.includes("generateContent");

  const hasIncompatibleModality = INCOMPATIBLE_GEMINI_TOKENS.some((token) =>
    lower.includes(token)
  );

  const hasPositiveTokenBudget =
    (raw.inputTokenLimit === undefined || raw.inputTokenLimit > 0) &&
    (raw.outputTokenLimit === undefined || raw.outputTokenLimit > 0);

  const compatible =
    supportsGenerateContent &&
    !hasIncompatibleModality &&
    hasPositiveTokenBudget;

  let priorityScore = 0;
  if (compatible) {
    if (lower.startsWith("gemini-")) priorityScore += 40;
    else if (lower.startsWith("gemma-")) priorityScore += 5;

    if (lower.includes("flash")) {
      priorityScore += 25;
    } else if (lower.includes("lite")) {
      priorityScore += 18;
    } else if (lower.includes("pro")) {
      priorityScore += 12;
    }

    if (lower.includes("exp") || lower.includes("experimental")) {
      priorityScore -= 15;
    }
    if (lower.includes("preview")) {
      priorityScore -= 8;
    }
    if (lower.includes("latest")) {
      priorityScore += 4;
    }

    priorityScore += Math.min(parseVersionScore(lower) * 4, 24);

    if (typeof raw.outputTokenLimit === "number" && raw.outputTokenLimit >= 4096) {
      priorityScore += 5;
    }
  }

  return {
    id,
    displayName: raw.displayName,
    description: raw.description,
    contextWindow: raw.inputTokenLimit,
    outputTokenLimit: raw.outputTokenLimit,
    supportedActions,
    supportsThinking: Boolean(raw.thinking),
    compatible,
    priorityScore,
  };
}

export class GeminiProvider implements AIProvider {
  readonly id = "gemini" as const;
  readonly name = "Google Gemini";

  async discoverModels(
    configuration: ProviderConfiguration,
    options?: { forceRefresh?: boolean; signal?: AbortSignal }
  ): Promise<DiscoveredModel[]> {
    const apiKey = configuration.apiKey.trim();
    if (!apiKey) {
      throw new Error(
        "Google Gemini API key is missing. Add your API key in Settings > AI Provider."
      );
    }

    if (!options?.forceRefresh) {
      const cached = getCachedModels({
        cacheScope: configuration.cacheScope,
        providerId: this.id,
      });
      if (cached) {
        return cached;
      }
    }

    const ai = new GoogleGenAI({ apiKey });
    const timeoutController = new AbortController();
    const timeoutId = window.setTimeout(() => timeoutController.abort(), 15000);
    const combinedSignal = combineAbortSignals(
      options?.signal,
      timeoutController.signal
    );

    try {
      const pager = await ai.models.list({
        config: {
          pageSize: 100,
          queryBase: true,
          abortSignal: combinedSignal,
        },
      });

      const discovered: DiscoveredModel[] = [];
      for await (const rawModel of pager) {
        if (combinedSignal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const classified = classifyGeminiModel(rawModel);
        if (classified) {
          discovered.push(classified);
        }
      }

      if (discovered.length > 0) {
        setCachedModels({
          cacheScope: configuration.cacheScope,
          providerId: this.id,
          models: discovered,
        });
      }

      return discovered;
    } catch (err) {
      if (options?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const clean = extractCleanErrorMessage(
        err,
        "Failed to discover available Google Gemini models.",
        this.name
      );
      throw new Error(clean.message);
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  selectCompatibleModel(
    models: DiscoveredModel[],
    excludedModelIds?: ReadonlySet<string>
  ): DiscoveredModel | null {
    return selectBestCompatibleModel(models, excludedModelIds);
  }

  async validateApiKey(
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<KeyValidationResult> {
    const apiKey = configuration.apiKey.trim();
    if (!apiKey) {
      return {
        ok: false,
        status: "missing_key",
        latencyMs: 0,
        message: "Google Gemini API key is missing.",
        models: [],
      };
    }

    const start = Date.now();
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
            "API key authenticated, but no compatible text-generation Gemini models are available.",
          models,
        };
      }
      return {
        ok: true,
        status: "connected",
        latencyMs: Date.now() - start,
        message: "Google Gemini API key verified.",
        models,
      };
    } catch (err) {
      return {
        ok: false,
        status: "error",
        latencyMs: Date.now() - start,
        message:
          err instanceof Error
            ? err.message
            : "Google Gemini API key validation failed.",
        models: [],
      };
    }
  }

  private async callModel(
    ai: GoogleGenAI,
    selectedModel: DiscoveredModel,
    messages: ProviderChatMessage[],
    systemInstruction: string,
    thinkingLevel: ThinkingDepth | undefined,
    externalSignal?: AbortSignal
  ): Promise<GenerateContentResponse> {
    const contents = messages.map((msg) => ({
      role: msg.role === "assistant" ? ("model" as const) : ("user" as const),
      parts: [{ text: msg.content.slice(0, 8000) }],
    }));

    const timeoutController = new AbortController();
    const timeoutId = window.setTimeout(() => timeoutController.abort(), 25000);
    const combinedSignal = combineAbortSignals(
      externalSignal,
      timeoutController.signal
    );

    const config: Record<string, unknown> = {
      systemInstruction,
      abortSignal: combinedSignal,
    };

    if (selectedModel.supportsThinking) {
      config.thinkingConfig = {
        thinkingLevel: mapThinkingLevel(thinkingLevel),
      };
    }

    try {
      return await ai.models.generateContent({
        model: selectedModel.id,
        contents,
        config,
      });
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  async generateResponse(
    messages: ProviderChatMessage[],
    systemInstruction: string,
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<AIResponse> {
    const apiKey = configuration.apiKey.trim();
    if (!apiKey) {
      throw new Error(
        "Google Gemini API key is missing. Add your API key in Settings > AI Provider."
      );
    }

    const ai = new GoogleGenAI({ apiKey });
    const discovered = await this.discoverModels(configuration, { signal });
    const primaryModel = this.selectCompatibleModel(discovered);

    if (!primaryModel) {
      throw new Error(
        "No compatible text-generation Gemini models are available for this API key."
      );
    }

    try {
      const response = await this.callModel(
        ai,
        primaryModel,
        messages,
        systemInstruction,
        configuration.thinkingLevel,
        signal
      );

      const reply = (response.text || "").trim();
      if (!reply) {
        throw new Error(
          "Google Gemini returned an empty response. Please retry."
        );
      }

      return {
        reply,
        providerId: "gemini",
      };
    } catch (primaryErr) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      const cleanPrimary = extractCleanErrorMessage(
        primaryErr,
        "Failed to generate response from Google Gemini.",
        this.name
      );

      const canFallback =
        cleanPrimary.isModelUnavailable &&
        !cleanPrimary.isAuthError &&
        !cleanPrimary.isPermissionError &&
        !cleanPrimary.isRateLimitError &&
        !cleanPrimary.isNetworkError;

      if (!canFallback) {
        throw new Error(cleanPrimary.message);
      }

      const refreshed = await this.discoverModels(configuration, {
        forceRefresh: true,
        signal,
      });
      const fallbackModel = this.selectCompatibleModel(
        refreshed,
        new Set([primaryModel.id])
      );

      if (!fallbackModel) {
        throw new Error(cleanPrimary.message);
      }

      try {
        const retryResponse = await this.callModel(
          ai,
          fallbackModel,
          messages,
          systemInstruction,
          configuration.thinkingLevel,
          signal
        );

        const retryReply = (retryResponse.text || "").trim();
        if (!retryReply) {
          throw new Error(
            "Google Gemini returned an empty response. Please retry."
          );
        }

        return {
          reply: retryReply,
          providerId: "gemini",
        };
      } catch (retryErr) {
        if (signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const cleanRetry = extractCleanErrorMessage(
          retryErr,
          "Failed to generate response from Google Gemini.",
          this.name
        );
        throw new Error(cleanRetry.message);
      }
    }
  }

  async testConnection(
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<ConnectionTestResult> {
    const keyValidation = await this.validateApiKey(configuration, signal);
    if (!keyValidation.ok) {
      return {
        ok: false,
        status: keyValidation.status,
        latencyMs: keyValidation.latencyMs,
        message: keyValidation.message,
      };
    }

    const start = Date.now();
    try {
      await this.generateResponse(
        [{ role: "user", content: "Reply with OK." }],
        "Respond with OK only.",
        configuration,
        signal
      );
      return {
        ok: true,
        status: "connected",
        latencyMs: Date.now() - start,
        message: "Connected to Google Gemini successfully.",
      };
    } catch (err) {
      return {
        ok: false,
        status: "error",
        latencyMs: Date.now() - start,
        message:
          err instanceof Error
            ? err.message
            : "Google Gemini connection test failed.",
      };
    }
  }
}

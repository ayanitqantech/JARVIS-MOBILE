import type { RequestCapability } from "../../types/jarvis";
import { extractDocumentedRateLimitHeaders } from "../quotaManager";
import { getCachedModels, setCachedModels } from "./modelCache";
import {
  combineAbortSignals,
  deriveModelsEndpoint,
  extractCleanErrorMessage,
  parseVersionScore,
  selectBestCompatibleModel,
  validateCustomEndpoint,
} from "./systemPromptBuilder";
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

const OFFICIAL_OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions";

const INCOMPATIBLE_OPENAI_TOKENS = [
  "embed",
  "whisper",
  "tts",
  "dall-e",
  "image",
  "sora",
  "moderation",
  "realtime",
  "transcribe",
  "audio",
  "-search",
  "search-",
  "babbage",
  "davinci",
  "curie",
  "ada",
  "instruct",
  "computer-use",
  "deep-research",
  "codex",
];

interface OpenAIModelRecord {
  id?: string;
  created?: number;
  owned_by?: string;
  shutdown_date?: number | null;
}

interface OpenAIModelsListResponse {
  data?: OpenAIModelRecord[];
  error?: {
    message?: string;
    type?: string;
    code?: string | number;
  };
}

interface OpenAIChatResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
    type?: string;
    code?: string | number;
  };
}

function isReasoningFamily(modelId: string): boolean {
  return /^o\d+(?:$|-)/.test(modelId.toLowerCase());
}

function isOpenAIVisionCapable(lowerId: string): boolean {
  return (
    lowerId.startsWith("gpt-4o") ||
    lowerId.startsWith("gpt-4.1") ||
    lowerId.startsWith("gpt-4.5") ||
    lowerId.startsWith("gpt-5") ||
    lowerId.includes("vision") ||
    lowerId.startsWith("chatgpt-4o")
  );
}

function classifyOpenAIModel(
  raw: OpenAIModelRecord,
  isCustomEndpoint: boolean
): DiscoveredModel | null {
  const id = (raw.id || "").trim();
  if (!id) return null;

  const lower = id.toLowerCase();
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof raw.shutdown_date === "number" && raw.shutdown_date <= nowSeconds) {
    return null;
  }

  const hasIncompatibleModality = INCOMPATIBLE_OPENAI_TOKENS.some((token) =>
    lower.includes(token)
  );
  const isRecognizedOfficialChatFamily =
    lower.startsWith("gpt-") ||
    lower.startsWith("chatgpt-") ||
    isReasoningFamily(lower);

  const compatible =
    !hasIncompatibleModality &&
    (isCustomEndpoint || isRecognizedOfficialChatFamily);

  const supportsVision = compatible && isOpenAIVisionCapable(lower);

  let priorityScore = 0;
  if (compatible) {
    if (lower.startsWith("gpt-")) priorityScore += 30;
    else if (lower.startsWith("chatgpt-")) priorityScore += 20;
    else if (isReasoningFamily(lower)) priorityScore += 10;

    if (lower.includes("mini")) priorityScore += 18;
    else if (lower.includes("nano")) priorityScore += 12;

    if (!/-\d{4}-\d{2}-\d{2}$/.test(lower)) {
      priorityScore += 8;
    }

    if (lower.includes("preview") || lower.includes("pro")) {
      priorityScore -= 8;
    }

    priorityScore += Math.min(parseVersionScore(lower) * 3, 20);
  }

  return {
    id,
    ownedBy: raw.owned_by,
    createdAt: raw.created,
    supportsVision,
    supportsDocuments: false,
    supportsImageGeneration: false,
    compatible,
    priorityScore,
  };
}

function buildOpenAIMessageContent(
  msg: ProviderChatMessage
): string | Array<Record<string, unknown>> {
  const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
  if (attachments.length === 0) return msg.content;

  let textContent = msg.content;
  const imageParts: Array<Record<string, unknown>> = [];

  for (const att of attachments) {
    if (att.extractedText) {
      textContent = `${textContent}\n\n[Attached File: ${att.name}]\n${att.extractedText.slice(0, 14000)}`.trim();
    } else if (att.kind === "image" && att.base64Data) {
      imageParts.push({
        type: "image_url",
        image_url: {
          url: `data:${att.mimeType};base64,${att.base64Data}`,
        },
      });
    } else if (att.mimeType === "application/pdf") {
      throw new ProviderRequestError(
        "Binary PDF inline analysis requires Google Gemini in this client-side setup. Switch Document Provider to Google Gemini in Settings > Image & File APIs.",
        { errorType: "unsupported" }
      );
    }
  }

  if (imageParts.length > 0) {
    return [
      { type: "text", text: textContent || "Analyze the attached image." },
      ...imageParts,
    ];
  }
  return textContent;
}

function toProviderRequestError(
  clean: ReturnType<typeof extractCleanErrorMessage>,
  headers?: { retryAfterHeader?: string | null; rateLimitHeaders?: Record<string, string> | null }
): ProviderRequestError {
  const errorType = clean.isAuthError || clean.isPermissionError
    ? "auth"
    : clean.isRateLimitError
      ? "quota"
      : clean.isModelUnavailable
        ? "model"
        : clean.isNetworkError
          ? "network"
          : "other";
  return new ProviderRequestError(clean.message, {
    errorType,
    statusCode: clean.statusCode,
    retryAfterHeader: headers?.retryAfterHeader,
    rateLimitHeaders: headers?.rateLimitHeaders,
  });
}

export class OpenAIProvider implements AIProvider {
  readonly id = "openai" as const;
  readonly name = "OpenAI";

  private resolveEndpoint(customEndpoint?: string): {
    endpoint: string;
    isCustom: boolean;
  } {
    const validated = validateCustomEndpoint(customEndpoint);
    if (validated) {
      return { endpoint: validated, isCustom: true };
    }
    return { endpoint: OFFICIAL_OPENAI_ENDPOINT, isCustom: false };
  }

  async discoverModels(
    configuration: ProviderConfiguration,
    options?: { forceRefresh?: boolean; signal?: AbortSignal }
  ): Promise<DiscoveredModel[]> {
    const apiKey = configuration.apiKey.trim();
    if (!apiKey) {
      throw new ProviderRequestError(
        "OpenAI API key is missing. Add your OpenAI key in Settings > AI Chat APIs.",
        { errorType: "auth", statusCode: 401 }
      );
    }

    const { endpoint: chatEndpoint, isCustom } = this.resolveEndpoint(
      configuration.customEndpoint
    );

    if (!options?.forceRefresh) {
      const cached = getCachedModels({
        cacheScope: configuration.cacheScope,
        providerId: this.id,
        endpointKey: chatEndpoint,
      });
      if (cached) {
        return cached;
      }
    }

    const modelsEndpoint = deriveModelsEndpoint(chatEndpoint);
    const timeoutController = new AbortController();
    const timeoutId = window.setTimeout(() => timeoutController.abort(), 15000);
    const combinedSignal = combineAbortSignals(
      options?.signal,
      timeoutController.signal
    );

    try {
      const res = await fetch(modelsEndpoint, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        signal: combinedSignal,
      });

      const payload = (await res
        .json()
        .catch(() => ({}))) as OpenAIModelsListResponse;

      if (!res.ok) {
        const apiMessage =
          payload?.error?.message || `OpenAI API returned HTTP ${res.status}`;
        const clean = extractCleanErrorMessage(
          JSON.stringify({
            error: { code: res.status, message: apiMessage },
          }),
          "Failed to discover available OpenAI models.",
          this.name
        );
        throw toProviderRequestError(clean, {
          retryAfterHeader: res.headers.get("retry-after"),
          rateLimitHeaders: extractDocumentedRateLimitHeaders(res.headers),
        });
      }

      const items = Array.isArray(payload?.data) ? payload.data : [];
      const discovered = items
        .map((item) => classifyOpenAIModel(item, isCustom))
        .filter((item): item is DiscoveredModel => item !== null);

      if (discovered.length > 0) {
        setCachedModels({
          cacheScope: configuration.cacheScope,
          providerId: this.id,
          endpointKey: chatEndpoint,
          models: discovered,
        });
      }

      return discovered;
    } catch (err) {
      if (options?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (err instanceof ProviderRequestError) throw err;
      const clean = extractCleanErrorMessage(
        err,
        "Failed to discover available OpenAI models.",
        this.name
      );
      throw toProviderRequestError(clean);
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  selectCompatibleModel(
    models: DiscoveredModel[],
    excludedModelIds?: ReadonlySet<string>,
    requiredCapability?: RequestCapability
  ): DiscoveredModel | null {
    const filtered = models.filter((m) => {
      if (!m.compatible) return false;
      if (requiredCapability === "vision") return Boolean(m.supportsVision);
      return true;
    });
    return selectBestCompatibleModel(filtered, excludedModelIds);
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
        message: "OpenAI API key is missing.",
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
            "API key authenticated, but no compatible chat-completion OpenAI models are available.",
          models,
        };
      }
      return {
        ok: true,
        status: "connected",
        latencyMs: Date.now() - start,
        message: "OpenAI API key verified.",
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
            : "OpenAI API key validation failed.",
        models: [],
      };
    }
  }

  private async sendCompletionRequest(
    endpoint: string,
    apiKey: string,
    modelId: string,
    messages: ProviderChatMessage[],
    systemInstruction: string,
    externalSignal?: AbortSignal
  ): Promise<{
    reply: string;
    rateLimitHeaders: Record<string, string> | null;
  }> {
    const timeoutController = new AbortController();
    const timeoutId = window.setTimeout(() => timeoutController.abort(), 25000);
    const combinedSignal = combineAbortSignals(
      externalSignal,
      timeoutController.signal
    );

    const requestBody: Record<string, unknown> = {
      model: modelId,
      messages: [
        { role: "system", content: systemInstruction },
        ...messages.map((m) => ({
          role: m.role,
          content: buildOpenAIMessageContent(m),
        })),
      ],
    };

    if (!isReasoningFamily(modelId)) {
      requestBody.temperature = 0.7;
    }

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: combinedSignal,
        body: JSON.stringify(requestBody),
      });

      const rateLimitHeaders = extractDocumentedRateLimitHeaders(res.headers);
      const retryAfterHeader = res.headers.get("retry-after");
      const payload = (await res.json().catch(() => ({}))) as OpenAIChatResponse;

      if (!res.ok) {
        const apiMessage =
          payload?.error?.message || `OpenAI API returned HTTP ${res.status}`;
        const clean = extractCleanErrorMessage(
          JSON.stringify({
            error: {
              code: res.status,
              message: apiMessage,
            },
          }),
          "Failed to generate response from OpenAI.",
          this.name
        );
        throw toProviderRequestError(clean, {
          retryAfterHeader,
          rateLimitHeaders,
        });
      }

      const reply = payload?.choices?.[0]?.message?.content?.trim() || "";
      if (!reply) {
        throw new ProviderRequestError(
          "OpenAI returned an empty response. Please retry.",
          { errorType: "other", rateLimitHeaders }
        );
      }

      return { reply, rateLimitHeaders };
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  async generateResponse(
    messages: ProviderChatMessage[],
    systemInstruction: string,
    configuration: ProviderConfiguration,
    signal?: AbortSignal,
    options?: GenerateResponseOptions
  ): Promise<AIResponse> {
    const apiKey = configuration.apiKey.trim();
    if (!apiKey) {
      throw new ProviderRequestError(
        "OpenAI API key is missing. Add your OpenAI key in Settings > AI Chat APIs.",
        { errorType: "auth", statusCode: 401 }
      );
    }

    const { endpoint } = this.resolveEndpoint(configuration.customEndpoint);
    const discovered = await this.discoverModels(configuration, { signal });
    const primaryModel = this.selectCompatibleModel(
      discovered,
      undefined,
      options?.requiredCapability
    );

    if (!primaryModel) {
      throw new ProviderRequestError(
        options?.requiredCapability === "vision"
          ? "No vision-capable OpenAI chat models are currently available for this API key."
          : "No compatible chat-completion OpenAI models are available for this API key.",
        { errorType: "unsupported" }
      );
    }

    try {
      const result = await this.sendCompletionRequest(
        endpoint,
        apiKey,
        primaryModel.id,
        messages,
        systemInstruction,
        signal
      );

      return {
        reply: result.reply,
        providerId: "openai",
        modelId: primaryModel.id,
        rateLimitHeaders: result.rateLimitHeaders,
      };
    } catch (primaryErr) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (
        primaryErr instanceof ProviderRequestError &&
        primaryErr.errorType === "unsupported"
      ) {
        throw primaryErr;
      }

      const cleanPrimary =
        primaryErr instanceof ProviderRequestError
          ? {
              message: primaryErr.message,
              statusCode: primaryErr.statusCode,
              isAuthError: primaryErr.errorType === "auth",
              isPermissionError: primaryErr.errorType === "auth",
              isRateLimitError: primaryErr.errorType === "quota",
              isNetworkError: primaryErr.errorType === "network",
              isModelUnavailable: primaryErr.errorType === "model",
            }
          : extractCleanErrorMessage(
              primaryErr,
              "Failed to generate response from OpenAI.",
              this.name
            );

      const canFallback =
        cleanPrimary.isModelUnavailable &&
        !cleanPrimary.isAuthError &&
        !cleanPrimary.isPermissionError &&
        !cleanPrimary.isRateLimitError &&
        !cleanPrimary.isNetworkError;

      if (!canFallback) {
        if (primaryErr instanceof ProviderRequestError) throw primaryErr;
        throw toProviderRequestError(cleanPrimary);
      }

      const refreshed = await this.discoverModels(configuration, {
        forceRefresh: true,
        signal,
      });
      const fallbackModel = this.selectCompatibleModel(
        refreshed,
        new Set([primaryModel.id]),
        options?.requiredCapability
      );

      if (!fallbackModel) {
        if (primaryErr instanceof ProviderRequestError) throw primaryErr;
        throw toProviderRequestError(cleanPrimary);
      }

      try {
        const retryResult = await this.sendCompletionRequest(
          endpoint,
          apiKey,
          fallbackModel.id,
          messages,
          systemInstruction,
          signal
        );

        return {
          reply: retryResult.reply,
          providerId: "openai",
          modelId: fallbackModel.id,
          rateLimitHeaders: retryResult.rateLimitHeaders,
        };
      } catch (retryErr) {
        if (signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        if (retryErr instanceof ProviderRequestError) throw retryErr;
        const cleanRetry = extractCleanErrorMessage(
          retryErr,
          "Failed to generate response from OpenAI.",
          this.name
        );
        throw toProviderRequestError(cleanRetry);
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
        message: "Connected to OpenAI successfully.",
      };
    } catch (err) {
      return {
        ok: false,
        status: "error",
        latencyMs: Date.now() - start,
        message:
          err instanceof Error
            ? err.message
            : "OpenAI connection test failed.",
      };
    }
  }
}

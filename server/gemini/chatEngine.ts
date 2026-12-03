import {
  ThinkingLevel,
  type GenerateContentResponse,
  type Model as GeminiApiModel,
} from "@google/genai";
import type { RequestCapability } from "../../src/types/jarvis";
import type {
  DiscoveredModel,
  ProviderChatMessage,
  ThinkingDepth,
} from "../../src/services/providers/types";
import {
  classifyServerGeminiError,
  getServerGeminiClient,
  isServerGeminiConfigured,
  ServerGeminiError,
} from "./geminiClient";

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
  "gemini-1.5",
  "gemini-2.0",
];

const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;
let cachedServerModels: { models: DiscoveredModel[]; expiresAtMs: number } | null =
  null;

function mapThinkingLevel(level?: ThinkingDepth): ThinkingLevel {
  if (level === "LOW") return ThinkingLevel.LOW;
  if (level === "HIGH") return ThinkingLevel.HIGH;
  return ThinkingLevel.MEDIUM;
}

function normalizeGeminiModelId(rawName: string | undefined): string {
  return (rawName || "").replace(/^models\//, "").trim();
}

function parseVersionScore(modelId: string): number {
  const match = modelId.match(/(\d+(?:\.\d+)?)/);
  if (!match) return 0;
  const val = Number.parseFloat(match[1]);
  return Number.isFinite(val) ? val : 0;
}

function classifyGeminiModel(raw: GeminiApiModel): DiscoveredModel | null {
  const id = normalizeGeminiModelId(raw.name);
  if (!id) return null;

  const lower = id.toLowerCase();
  if (lower === "gemini-pro") return null;

  const supportedActions = Array.isArray(raw.supportedActions)
    ? raw.supportedActions
    : [];

  const supportsGenerateContent =
    supportedActions.length === 0 ||
    supportedActions.includes("generateContent");

  const isImageGenModel =
    lower.includes("image") ||
    lower.includes("nano-banana") ||
    lower.includes("imagen");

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

    if (lower.includes("4-hydrogen")) priorityScore += 32;
    else if (lower.includes("flash")) priorityScore += 25;
    else if (lower.includes("lite")) priorityScore += 18;
    else if (lower.includes("pro") || lower.includes("neon")) priorityScore += 12;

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
    supportsThinking:
      Boolean(raw.thinking) ||
      lower.includes("gemini-4-") ||
      lower.includes("gemini-3"),
    supportsVision: compatible && lower.startsWith("gemini-"),
    supportsDocuments: compatible && lower.startsWith("gemini-"),
    supportsImageGeneration: isImageGenModel && supportsGenerateContent,
    compatible,
    priorityScore,
  };
}

function selectBestModel(
  models: DiscoveredModel[],
  excludedModelIds?: ReadonlySet<string>,
  requiredCapability?: RequestCapability
): DiscoveredModel | null {
  const eligible = models.filter((m) => {
    if (!m.compatible) return false;
    if (excludedModelIds && excludedModelIds.has(m.id)) return false;
    if (requiredCapability === "vision") return m.supportsVision !== false;
    if (requiredCapability === "document_analysis") {
      return m.supportsDocuments !== false;
    }
    return true;
  });

  if (eligible.length === 0) return null;

  eligible.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) {
      return b.priorityScore - a.priorityScore;
    }
    return a.id.localeCompare(b.id);
  });

  return eligible[0] || null;
}

function buildGeminiParts(
  msg: ProviderChatMessage
): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  if (Array.isArray(msg.attachments)) {
    for (const att of msg.attachments) {
      if (att.extractedText) {
        parts.push({
          text: `[Attached Document: ${att.name}]\n${att.extractedText.slice(0, 16000)}`,
        });
      } else if (att.base64Data) {
        parts.push({
          inlineData: {
            mimeType: att.mimeType,
            data: att.base64Data,
          },
        });
      }
    }
  }
  const text = (msg.content || "").slice(0, 8000).trim();
  if (text) {
    parts.push({ text });
  }
  return parts.length > 0 ? parts : [{ text: " " }];
}

function combineSignals(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const timeoutCtrl = new AbortController();
  const timer = setTimeout(() => timeoutCtrl.abort(), timeoutMs);
  const cleanup = () => clearTimeout(timer);

  if (!externalSignal) {
    return { signal: timeoutCtrl.signal, cleanup };
  }
  if ("any" in AbortSignal) {
    return {
      signal: AbortSignal.any([externalSignal, timeoutCtrl.signal]),
      cleanup,
    };
  }
  const combined = new AbortController();
  const onAbort = () => combined.abort();
  if (externalSignal.aborted || timeoutCtrl.signal.aborted) {
    combined.abort();
    return { signal: combined.signal, cleanup };
  }
  externalSignal.addEventListener("abort", onAbort, { once: true });
  timeoutCtrl.signal.addEventListener("abort", onAbort, { once: true });
  return {
    signal: combined.signal,
    cleanup: () => {
      cleanup();
      externalSignal.removeEventListener("abort", onAbort);
    },
  };
}

export async function discoverServerGeminiModels(options?: {
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<DiscoveredModel[]> {
  if (
    !options?.forceRefresh &&
    cachedServerModels &&
    cachedServerModels.expiresAtMs > Date.now()
  ) {
    return cachedServerModels.models;
  }

  const ai = getServerGeminiClient();
  const { signal, cleanup } = combineSignals(options?.signal, 15000);

  try {
    const pager = await ai.models.list({
      config: {
        pageSize: 100,
        queryBase: true,
        abortSignal: signal,
      },
    });

    const discovered: DiscoveredModel[] = [];
    for await (const rawModel of pager) {
      if (signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const classified = classifyGeminiModel(rawModel);
      if (classified) {
        discovered.push(classified);
      }
    }

    if (discovered.length > 0) {
      cachedServerModels = {
        models: discovered,
        expiresAtMs: Date.now() + MODEL_CACHE_TTL_MS,
      };
    }

    return discovered;
  } catch (err) {
    if (options?.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const clean = classifyServerGeminiError(
      err,
      "Failed to discover available Google Gemini models."
    );
    throw new ServerGeminiError(clean.message, {
      errorType: clean.errorType,
      statusCode: clean.statusCode,
    });
  } finally {
    cleanup();
  }
}

const DEFAULT_FALLBACK_CHAT_MODEL: DiscoveredModel = {
  id: "gemini-4-hydrogen",
  displayName: "Gemini 4 Hydrogen",
  supportsThinking: true,
  supportsVision: true,
  supportsDocuments: true,
  compatible: true,
  priorityScore: 100,
};

async function resolveChatModel(params: {
  requiredCapability?: RequestCapability;
  preferredModelId?: string;
  excluded?: ReadonlySet<string>;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<DiscoveredModel> {
  const models = await discoverServerGeminiModels({
    forceRefresh: params.forceRefresh,
    signal: params.signal,
  });
  if (params.preferredModelId?.trim()) {
    const cleanPref = params.preferredModelId.replace(/^models\//, "").trim();
    const matched = models.find(
      (m) =>
        m.id === cleanPref &&
        m.compatible &&
        !(params.excluded && params.excluded.has(m.id))
    );
    if (matched) {
      return matched;
    }
  }
  const selected = selectBestModel(
    models,
    params.excluded,
    params.requiredCapability
  );
  if (selected) {
    return selected;
  }
  if (!params.excluded?.has(DEFAULT_FALLBACK_CHAT_MODEL.id)) {
    return DEFAULT_FALLBACK_CHAT_MODEL;
  }
  throw new ServerGeminiError(
    "No compatible Google Gemini models are available for this request.",
    { errorType: "model", statusCode: 404 }
  );
}

function buildGenerateConfig(params: {
  systemInstruction: string;
  selectedModel: DiscoveredModel;
  thinkingLevel?: ThinkingDepth;
  abortSignal: AbortSignal;
}): Record<string, unknown> {
  const config: Record<string, unknown> = {
    systemInstruction: params.systemInstruction,
    abortSignal: params.abortSignal,
  };
  if (params.selectedModel.supportsThinking) {
    config.thinkingConfig = {
      thinkingLevel: mapThinkingLevel(params.thinkingLevel),
    };
  }
  return config;
}

export async function generateServerGeminiChat(params: {
  messages: ProviderChatMessage[];
  systemInstruction: string;
  thinkingLevel?: ThinkingDepth;
  requiredCapability?: RequestCapability;
  preferredModelId?: string;
  signal?: AbortSignal;
}): Promise<{ reply: string; providerId: "gemini"; modelId: string }> {
  const ai = getServerGeminiClient();
  const contents = params.messages.map((msg) => ({
    role: msg.role === "assistant" ? ("model" as const) : ("user" as const),
    parts: buildGeminiParts(msg),
  }));

  const primaryModel = await resolveChatModel({
    requiredCapability: params.requiredCapability,
    preferredModelId: params.preferredModelId,
    signal: params.signal,
  });

  const runOnce = async (model: DiscoveredModel): Promise<GenerateContentResponse> => {
    const { signal, cleanup } = combineSignals(params.signal, 45000);
    try {
      return await ai.models.generateContent({
        model: model.id,
        contents,
        config: buildGenerateConfig({
          systemInstruction: params.systemInstruction,
          selectedModel: model,
          thinkingLevel: params.thinkingLevel,
          abortSignal: signal,
        }),
      });
    } finally {
      cleanup();
    }
  };

  try {
    const response = await runOnce(primaryModel);
    const reply = (response.text || "").trim();
    if (!reply) {
      throw new ServerGeminiError(
        "Google Gemini returned an empty response. Please retry.",
        { errorType: "other", statusCode: 502 }
      );
    }
    return { reply, providerId: "gemini", modelId: primaryModel.id };
  } catch (err) {
    if (params.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const clean = classifyServerGeminiError(
      err,
      "Failed to generate response from Google Gemini."
    );
    const canFallback =
      clean.isModelUnavailable &&
      !clean.isAuthError &&
      !clean.isPermissionError &&
      !clean.isRateLimitError;

    if (!canFallback) {
      throw new ServerGeminiError(clean.message, {
        errorType: clean.errorType,
        statusCode: clean.statusCode,
      });
    }

    const fallbackModel = await resolveChatModel({
      requiredCapability: params.requiredCapability,
      excluded: new Set([primaryModel.id]),
      forceRefresh: true,
      signal: params.signal,
    });

    try {
      const retryResponse = await runOnce(fallbackModel);
      const retryReply = (retryResponse.text || "").trim();
      if (!retryReply) {
        throw new ServerGeminiError(
          "Google Gemini returned an empty response. Please retry.",
          { errorType: "other", statusCode: 502 }
        );
      }
      return { reply: retryReply, providerId: "gemini", modelId: fallbackModel.id };
    } catch (retryErr) {
      if (params.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const cleanRetry = classifyServerGeminiError(
        retryErr,
        "Failed to generate response from Google Gemini."
      );
      throw new ServerGeminiError(cleanRetry.message, {
        errorType: cleanRetry.errorType,
        statusCode: cleanRetry.statusCode,
      });
    }
  }
}

export async function generateServerGeminiChatStream(params: {
  messages: ProviderChatMessage[];
  systemInstruction: string;
  thinkingLevel?: ThinkingDepth;
  requiredCapability?: RequestCapability;
  preferredModelId?: string;
  signal?: AbortSignal;
  onMeta?: (modelId: string) => void;
  onChunk: (textChunk: string) => void;
}): Promise<{ reply: string; providerId: "gemini"; modelId: string }> {
  const ai = getServerGeminiClient();
  const contents = params.messages.map((msg) => ({
    role: msg.role === "assistant" ? ("model" as const) : ("user" as const),
    parts: buildGeminiParts(msg),
  }));

  const primaryModel = await resolveChatModel({
    requiredCapability: params.requiredCapability,
    preferredModelId: params.preferredModelId,
    signal: params.signal,
  });

  const runStreamOnce = async (
    model: DiscoveredModel
  ): Promise<{ reply: string; modelId: string }> => {
    const { signal, cleanup } = combineSignals(params.signal, 60000);
    let accumulated = "";
    try {
      params.onMeta?.(model.id);
      const stream = await ai.models.generateContentStream({
        model: model.id,
        contents,
        config: buildGenerateConfig({
          systemInstruction: params.systemInstruction,
          selectedModel: model,
          thinkingLevel: params.thinkingLevel,
          abortSignal: signal,
        }),
      });
      for await (const chunk of stream) {
        if (signal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const piece = chunk.text || "";
        if (piece) {
          accumulated += piece;
          params.onChunk(piece);
        }
      }
      const finalReply = accumulated.trim();
      if (!finalReply) {
        throw new ServerGeminiError(
          "Google Gemini returned an empty response. Please retry.",
          { errorType: "other", statusCode: 502 }
        );
      }
      return { reply: finalReply, modelId: model.id };
    } finally {
      cleanup();
    }
  };

  try {
    const res = await runStreamOnce(primaryModel);
    return { ...res, providerId: "gemini" };
  } catch (err) {
    if (params.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const clean = classifyServerGeminiError(
      err,
      "Failed to stream response from Google Gemini."
    );
    const canFallback =
      clean.isModelUnavailable &&
      !clean.isAuthError &&
      !clean.isPermissionError &&
      !clean.isRateLimitError;

    if (!canFallback) {
      throw new ServerGeminiError(clean.message, {
        errorType: clean.errorType,
        statusCode: clean.statusCode,
      });
    }

    const fallbackModel = await resolveChatModel({
      requiredCapability: params.requiredCapability,
      excluded: new Set([primaryModel.id]),
      forceRefresh: true,
      signal: params.signal,
    });

    try {
      const res = await runStreamOnce(fallbackModel);
      return { ...res, providerId: "gemini" };
    } catch (retryErr) {
      if (params.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const cleanRetry = classifyServerGeminiError(
        retryErr,
        "Failed to stream response from Google Gemini."
      );
      throw new ServerGeminiError(cleanRetry.message, {
        errorType: cleanRetry.errorType,
        statusCode: cleanRetry.statusCode,
      });
    }
  }
}

export async function testServerGeminiConnection(signal?: AbortSignal): Promise<{
  ok: boolean;
  status: "connected" | "error" | "missing_key";
  latencyMs: number;
  message: string;
}> {
  if (!isServerGeminiConfigured()) {
    return {
      ok: false,
      status: "missing_key",
      latencyMs: 0,
      message:
        "Server GEMINI_API_KEY is not configured yet. Set it in Settings > Secrets.",
    };
  }

  const start = Date.now();
  try {
    await generateServerGeminiChat({
      messages: [{ role: "user", content: "Reply with OK." }],
      systemInstruction: "Respond with OK only.",
      thinkingLevel: "LOW",
      signal,
    });
    return {
      ok: true,
      status: "connected",
      latencyMs: Date.now() - start,
      message: "Connected to Google Gemini on server successfully.",
    };
  } catch (err) {
    const clean = classifyServerGeminiError(
      err,
      "Google Gemini server connection test failed."
    );
    return {
      ok: false,
      status: "error",
      latencyMs: Date.now() - start,
      message: clean.message,
    };
  }
}

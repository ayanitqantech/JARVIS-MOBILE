import type {
  ImageAspectRatio,
  UniversalModelRecord,
} from "../../../types/jarvis";
import { sanitizeSecretString } from "../../secureKeyStorage";
import {
  ProviderRequestError,
  type GenerateResponseOptions,
  type ProviderChatMessage,
} from "../types";
import {
  buildProviderError,
  consumeSseStream,
  withTimeoutSignal,
} from "../universalHttp";

const GEMINI_API_BASE_DEFAULT = "https://generativelanguage.googleapis.com/v1beta";

interface GeminiModelListResponse {
  models?: Array<{
    name?: string;
    displayName?: string;
    description?: string;
    inputTokenLimit?: number;
    outputTokenLimit?: number;
    supportedGenerationMethods?: string[];
  }>;
}

interface GeminiCandidatePart {
  text?: string;
  thought?: boolean;
  inlineData?: {
    mimeType?: string;
    data?: string;
  };
}

interface GeminiGenerateResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiCandidatePart[];
    };
    finishReason?: string;
  }>;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

function normalizeGeminiBaseUrl(raw?: string): string {
  const cleaned = (raw || "").trim().replace(/\/+$/, "");
  if (!cleaned || cleaned === "/api/gemini") {
    return GEMINI_API_BASE_DEFAULT;
  }
  return cleaned;
}

function normalizeModelId(rawName: string): string {
  return rawName.trim().replace(/^models\//, "");
}

function inferGeminiCapabilities(modelId: string, methods: string[]) {
  const lower = modelId.toLowerCase();
  const supportsGen = methods.includes("generateContent");
  const supportsEmbed =
    methods.includes("embedContent") || methods.includes("batchEmbedContents");
  const isImageGen =
    supportsGen &&
    (lower.includes("image") || lower.includes("imagen"));
  const isTts = supportsGen && lower.includes("tts");
  const isEmbeddingOnly = supportsEmbed && !supportsGen;
  const isChat = supportsGen && !isImageGen && !isTts;
  const isReasoning =
    isChat &&
    (lower.includes("pro") ||
      lower.includes("thinking") ||
      lower.includes("2.5") ||
      lower.includes("3"));

  return {
    chat: isChat,
    reasoning: isReasoning,
    image_generation: isImageGen,
    vision: supportsGen && !isTts && !isEmbeddingOnly,
    stt: false,
    tts: isTts,
    video: isChat && (lower.includes("2.0") || lower.includes("2.5") || lower.includes("3")),
    embeddings: supportsEmbed,
    document_analysis: isChat,
    streaming: isChat,
  };
}

export async function discoverDirectGeminiModels(params: {
  baseUrl?: string;
  apiKey: string;
  providerInstanceId?: string;
  signal?: AbortSignal;
}): Promise<UniversalModelRecord[]> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new ProviderRequestError(
      "Add a Google Gemini API key from Google AI Studio first.",
      { errorType: "auth", statusCode: 401 }
    );
  }

  const base = normalizeGeminiBaseUrl(params.baseUrl);
  const { signal, cleanup } = withTimeoutSignal(params.signal, 15_000);
  try {
    const res = await fetch(`${base}/models?pageSize=100`, {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
      },
      signal,
    });

    const payload = (await res.json().catch(() => ({}))) as GeminiModelListResponse;
    if (!res.ok) {
      throw buildProviderError(
        res.status,
        payload,
        "Failed to list Google Gemini models.",
        "Google Gemini",
        res.headers
      );
    }

    const list = Array.isArray(payload.models) ? payload.models : [];
    const results: UniversalModelRecord[] = [];
    for (const raw of list) {
      const id = normalizeModelId(raw.name || "");
      if (!id) continue;
      const methods = Array.isArray(raw.supportedGenerationMethods)
        ? raw.supportedGenerationMethods
        : [];
      const caps = inferGeminiCapabilities(id, methods);
      if (!caps.chat && !caps.image_generation && !caps.embeddings && !caps.tts) {
        continue;
      }
      results.push({
        id,
        displayName: raw.displayName?.trim() || id,
        providerType: "gemini",
        providerInstanceId: params.providerInstanceId || "gemini",
        description: raw.description?.trim().slice(0, 180),
        contextWindow: raw.inputTokenLimit,
        maxOutputTokens: raw.outputTokenLimit,
        capabilities: caps,
        pricingTier: "unknown",
        pricingSummary: "Direct Google AI Studio BYOK key",
        inputModalities: caps.vision
          ? ["text", "image", "pdf"]
          : caps.embeddings
            ? ["text"]
            : ["text"],
        outputModalities: caps.image_generation
          ? ["image", "text"]
          : caps.tts
            ? ["audio"]
            : caps.embeddings
              ? ["embeddings"]
              : ["text"],
        supportedProtocols: ["gemini_direct"],
        discovered: true,
      });
    }

    results.sort((a, b) => {
      const aChat = a.capabilities.chat ? 1 : 0;
      const bChat = b.capabilities.chat ? 1 : 0;
      if (aChat !== bChat) return bChat - aChat;
      const aCtx = typeof a.contextWindow === "number" ? a.contextWindow : 0;
      const bCtx = typeof b.contextWindow === "number" ? b.contextWindow : 0;
      if (aCtx !== bCtx) return bCtx - aCtx;
      return a.id.localeCompare(b.id);
    });

    return results;
  } catch (err) {
    if (params.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (err instanceof ProviderRequestError) throw err;
    throw new ProviderRequestError(
      sanitizeSecretString(
        err instanceof Error ? err.message : "Network error reaching Google Gemini."
      ),
      { errorType: "network" }
    );
  } finally {
    cleanup();
  }
}

function buildGeminiContents(messages: ProviderChatMessage[]) {
  const contents: Array<{
    role: "user" | "model";
    parts: Array<Record<string, unknown>>;
  }> = [];

  for (const msg of messages) {
    const role = msg.role === "assistant" ? "model" : "user";
    const parts: Array<Record<string, unknown>> = [];

    if (Array.isArray(msg.attachments)) {
      for (const att of msg.attachments) {
        if (att.base64Data && (att.kind === "image" || att.mimeType === "application/pdf")) {
          parts.push({
            inlineData: {
              mimeType: att.mimeType || (att.kind === "image" ? "image/png" : "application/pdf"),
              data: att.base64Data,
            },
          });
        } else if (att.extractedText) {
          parts.push({
            text: `[Attached Document: ${att.name}]\n${att.extractedText.slice(0, 24000)}`,
          });
        }
      }
    }

    const text = (msg.content || "").trim();
    if (text) {
      parts.push({ text });
    }

    if (parts.length === 0) continue;

    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  }

  return contents;
}

export async function executeDirectGeminiChat(params: {
  baseUrl?: string;
  apiKey: string;
  modelId: string;
  messages: ProviderChatMessage[];
  systemInstruction: string;
  thinkingLevel?: "LOW" | "MEDIUM" | "HIGH";
  signal?: AbortSignal;
  options?: GenerateResponseOptions;
}): Promise<{
  reply: string;
  modelId: string;
  rateLimitHeaders?: Record<string, string>;
}> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new ProviderRequestError(
      "Google Gemini API key is missing. Add your key in Settings → AI Provider API Keys.",
      { errorType: "auth", statusCode: 401 }
    );
  }

  const base = normalizeGeminiBaseUrl(params.baseUrl);
  const modelId = normalizeModelId(params.modelId || "");
  if (!modelId) {
    throw new ProviderRequestError(
      "No compatible Google Gemini model is selected or discovered yet. Refresh models in Settings → AI Provider API Keys.",
      { errorType: "model", statusCode: 400 }
    );
  }
  const contents = buildGeminiContents(params.messages);
  if (contents.length === 0) {
    throw new ProviderRequestError("Prompt cannot be empty.", {
      errorType: "unsupported",
      statusCode: 400,
    });
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig: {
      temperature: params.thinkingLevel === "HIGH" ? 0.35 : 0.7,
    },
  };

  if (params.systemInstruction.trim()) {
    body.systemInstruction = {
      parts: [{ text: params.systemInstruction.trim() }],
    };
  }

  const { signal, cleanup } = withTimeoutSignal(params.signal, 45_000);
  try {
    const streamUrl = `${base}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;
    const res = await fetch(streamUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw buildProviderError(
        res.status,
        errBody,
        "Google Gemini request failed.",
        "Google Gemini",
        res.headers
      );
    }

    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (!res.body || ct.includes("application/json")) {
      const payload = (await res.json().catch(() => ({}))) as GeminiGenerateResponse;
      const parts = payload.candidates?.[0]?.content?.parts || [];
      const reply = parts
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text || "")
        .join("")
        .trim();
      if (!reply) {
        throw new ProviderRequestError(
          "Google Gemini returned an empty response.",
          { errorType: "other" }
        );
      }
      params.options?.onStreamText?.(reply, reply);
      return { reply, modelId };
    }

    let accumulated = "";
    await consumeSseStream(res.body, signal, (evt) => {
      if (!evt.data || evt.data === "[DONE]") return;
      try {
        const parsed = JSON.parse(evt.data) as GeminiGenerateResponse;
        const parts = parsed.candidates?.[0]?.content?.parts || [];
        let delta = "";
        for (const p of parts) {
          if (!p.thought && typeof p.text === "string") {
            delta += p.text;
          }
        }
        if (delta) {
          accumulated += delta;
          params.options?.onStreamText?.(accumulated, delta);
        }
      } catch {
        // Ignore malformed SSE keepalive frame
      }
    });

    const finalReply = accumulated.trim();
    if (!finalReply) {
      throw new ProviderRequestError(
        "Google Gemini stream completed without output.",
        { errorType: "other" }
      );
    }
    return { reply: finalReply, modelId };
  } catch (err) {
    if (params.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (err instanceof ProviderRequestError) throw err;
    throw new ProviderRequestError(
      sanitizeSecretString(
        err instanceof Error ? err.message : "Network error reaching Google Gemini."
      ),
      { errorType: "network" }
    );
  } finally {
    cleanup();
  }
}

export async function executeDirectGeminiImageGeneration(params: {
  baseUrl?: string;
  apiKey: string;
  modelId: string;
  prompt: string;
  aspectRatio?: ImageAspectRatio;
  referenceImageBase64?: string;
  referenceMimeType?: string;
  signal?: AbortSignal;
}): Promise<{ dataUrl: string; mimeType: string; modelId: string }> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new ProviderRequestError(
      "Google Gemini API key is required for direct image generation.",
      { errorType: "auth", statusCode: 401 }
    );
  }

  const base = normalizeGeminiBaseUrl(params.baseUrl);
  const modelId = normalizeModelId(params.modelId || "");
  if (!modelId) {
    throw new ProviderRequestError(
      "No compatible Google Gemini image generation model is selected or discovered yet.",
      { errorType: "model", statusCode: 400 }
    );
  }
  const parts: Array<Record<string, unknown>> = [];
  if (params.referenceImageBase64) {
    parts.push({
      inlineData: {
        mimeType: params.referenceMimeType || "image/png",
        data: params.referenceImageBase64,
      },
    });
  }
  const ratioHint = params.aspectRatio
    ? ` Aspect ratio: ${params.aspectRatio}.`
    : "";
  parts.push({ text: `${params.prompt.trim()}${ratioHint}` });

  const { signal, cleanup } = withTimeoutSignal(params.signal, 60_000);
  try {
    const res = await fetch(
      `${base}/models/${encodeURIComponent(modelId)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: {
            responseModalities: ["TEXT", "IMAGE"],
          },
        }),
        signal,
      }
    );

    const payload = (await res.json().catch(() => ({}))) as GeminiGenerateResponse;
    if (!res.ok) {
      throw buildProviderError(
        res.status,
        payload,
        "Google Gemini image generation failed.",
        "Google Gemini",
        res.headers
      );
    }

    const imagePart = (payload.candidates?.[0]?.content?.parts || []).find(
      (p) => Boolean(p.inlineData?.data)
    );
    if (!imagePart?.inlineData?.data) {
      throw new ProviderRequestError(
        `Model "${modelId}" did not return image bytes. Verify it supports image output.`,
        { errorType: "unsupported", statusCode: 400 }
      );
    }

    const mimeType = imagePart.inlineData.mimeType || "image/png";
    return {
      dataUrl: `data:${mimeType};base64,${imagePart.inlineData.data}`,
      mimeType,
      modelId,
    };
  } finally {
    cleanup();
  }
}

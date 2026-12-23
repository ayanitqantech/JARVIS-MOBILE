import type {
  ImageAspectRatio,
  ImageQualityTier,
  ProviderCreditsSummary,
  UniversalModelRecord,
} from "../../../types/jarvis";
import { extractDocumentedRateLimitHeaders } from "../../quotaManager";
import {
  ProviderRequestError,
  type GenerateResponseOptions,
  type ProviderChatMessage,
} from "../types";
import {
  buildProviderError,
  consumeSseStream,
  smartProviderFetch,
  withTimeoutSignal,
} from "../universalHttp";
import { buildOpenAIMessageContent } from "./openaiCompatibleAdapter";

const OPENROUTER_BASE_DEFAULT = "https://openrouter.ai/api/v1";

function buildOpenRouterHeaders(
  apiKey?: string,
  extra?: Record<string, string>
): Record<string, string> {
  const appOrigin =
    typeof window !== "undefined" &&
    window.location?.origin &&
    !window.location.origin.startsWith("file:")
      ? window.location.origin
      : "https://github.com/ayanitqantech/JARVIS-MOBILE";

  return {
    "HTTP-Referer": appOrigin,
    "X-Title": "JARVIS Mobile",
    ...(apiKey?.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {}),
    ...(extra || {}),
  };
}

interface RawOpenRouterModel {
  id?: string;
  name?: string;
  description?: string;
  context_length?: number;
  architecture?: {
    input_modalities?: string[];
    output_modalities?: string[];
    modality?: string;
  };
  pricing?: {
    prompt?: string | number;
    completion?: string | number;
    image?: string | number;
    request?: string | number;
  };
  top_provider?: {
    max_completion_tokens?: number;
  };
  supported_parameters?: string[];
}

function parseOpenRouterModel(
  raw: RawOpenRouterModel,
  fromImagesEndpoint: boolean,
  instanceId?: string
): UniversalModelRecord | null {
  const id = (raw.id || "").trim();
  if (!id) return null;
  const lower = id.toLowerCase();

  const inputMods = Array.isArray(raw.architecture?.input_modalities)
    ? raw.architecture!.input_modalities.map((s) => String(s).toLowerCase())
    : ["text"];
  const outputMods = Array.isArray(raw.architecture?.output_modalities)
    ? raw.architecture!.output_modalities.map((s) => String(s).toLowerCase())
    : fromImagesEndpoint
      ? ["image"]
      : ["text"];

  const promptPrice = Number(raw.pricing?.prompt ?? NaN);
  const completionPrice = Number(raw.pricing?.completion ?? NaN);
  const imagePrice = Number(raw.pricing?.image ?? NaN);

  const isFree =
    id === "openrouter/free" ||
    lower.endsWith(":free") ||
    (Number.isFinite(promptPrice) &&
      Number.isFinite(completionPrice) &&
      promptPrice === 0 &&
      completionPrice === 0 &&
      (!Number.isFinite(imagePrice) || imagePrice === 0));

  const supportsImageOutput =
    fromImagesEndpoint || outputMods.includes("image");
  const supportsTextOutput =
    outputMods.includes("text") || !supportsImageOutput;
  const supportsVision = inputMods.includes("image");
  const supportsVideo = inputMods.includes("video");
  const supportsSttInput = inputMods.includes("audio");
  const supportsEmbeddingsOutput = outputMods.includes("embeddings");
  const supportsReasoning =
    (Array.isArray(raw.supported_parameters) &&
      (raw.supported_parameters.includes("reasoning") ||
        raw.supported_parameters.includes("include_reasoning"))) ||
    lower.includes("deepseek-r1") ||
    lower.includes("reasoner") ||
    lower.includes("thinking") ||
    lower.includes("/o1") ||
    lower.includes("/o3") ||
    lower.includes("/o4") ||
    lower.includes("qwq");

  let pricingSummary = "OpenRouter usage pricing";
  if (isFree) {
    pricingSummary = "$0 Free tier (rate-limited)";
  } else if (Number.isFinite(imagePrice) && imagePrice > 0) {
    pricingSummary = `$${imagePrice.toFixed(4)}/img`;
  } else if (Number.isFinite(promptPrice) && promptPrice > 0) {
    const perMIn = (promptPrice * 1_000_000).toFixed(2);
    const perMOut = Number.isFinite(completionPrice)
      ? (completionPrice * 1_000_000).toFixed(2)
      : "0.00";
    pricingSummary = `$${perMIn} in · $${perMOut} out / 1M`;
  }

  return {
    id,
    displayName: (raw.name || id).trim(),
    providerType: "openrouter",
    providerInstanceId: instanceId,
    description: raw.description?.slice(0, 180),
    contextWindow: raw.context_length,
    maxOutputTokens: raw.top_provider?.max_completion_tokens,
    capabilities: {
      chat: supportsTextOutput && !supportsEmbeddingsOutput,
      reasoning: supportsReasoning,
      image_generation: supportsImageOutput,
      vision: supportsVision,
      stt: supportsSttInput,
      tts: false,
      video: supportsVideo,
      embeddings: supportsEmbeddingsOutput,
      document_analysis: supportsTextOutput,
      streaming: supportsTextOutput,
    },
    pricingTier: isFree ? "free" : "paid",
    pricingSummary,
    promptPricePer1M: Number.isFinite(promptPrice)
      ? (promptPrice * 1_000_000).toFixed(2)
      : undefined,
    completionPricePer1M: Number.isFinite(completionPrice)
      ? (completionPrice * 1_000_000).toFixed(2)
      : undefined,
    imagePrice: Number.isFinite(imagePrice) ? String(imagePrice) : undefined,
    inputModalities: inputMods,
    outputModalities: outputMods,
    discovered: true,
  };
}

export async function discoverOpenRouterModels(params: {
  baseUrl?: string;
  apiKey?: string;
  providerInstanceId?: string;
  signal?: AbortSignal;
}): Promise<UniversalModelRecord[]> {
  const base = (params.baseUrl || OPENROUTER_BASE_DEFAULT).replace(/\/+$/, "");
  const headers = buildOpenRouterHeaders(params.apiKey);
  const { signal, cleanup } = withTimeoutSignal(params.signal, 22_000);

  try {
    const [chatRes, imageRes] = await Promise.all([
      smartProviderFetch({
        url: `${base}/models`,
        method: "GET",
        headers,
        signal,
      }),
      smartProviderFetch({
        url: `${base}/images/models`,
        method: "GET",
        headers,
        signal,
      }).catch(() => null),
    ]);

    if (!chatRes.ok) {
      const errBody = await chatRes.json().catch(() => ({}));
      throw buildProviderError(
        chatRes.status,
        errBody,
        "Failed to discover OpenRouter models.",
        "OpenRouter",
        chatRes.headers
      );
    }

    const chatJson = (await chatRes.json().catch(() => ({}))) as {
      data?: RawOpenRouterModel[];
    };
    const imgJson = imageRes?.ok
      ? ((await imageRes.json().catch(() => ({}))) as {
          data?: RawOpenRouterModel[];
        })
      : { data: [] };

    const byId = new Map<string, UniversalModelRecord>();
    for (const raw of chatJson.data || []) {
      const parsed = parseOpenRouterModel(raw, false, params.providerInstanceId);
      if (parsed) byId.set(parsed.id, parsed);
    }
    for (const raw of imgJson.data || []) {
      const parsed = parseOpenRouterModel(raw, true, params.providerInstanceId);
      if (!parsed) continue;
      const existing = byId.get(parsed.id);
      if (existing) {
        existing.capabilities.image_generation = true;
      } else {
        byId.set(parsed.id, parsed);
      }
    }

    const list = Array.from(byId.values());
    list.sort((a, b) => {
      if (a.pricingTier === "free" && b.pricingTier !== "free") return -1;
      if (b.pricingTier === "free" && a.pricingTier !== "free") return 1;
      const aCtx = typeof a.contextWindow === "number" ? a.contextWindow : 0;
      const bCtx = typeof b.contextWindow === "number" ? b.contextWindow : 0;
      if (aCtx !== bCtx) return bCtx - aCtx;
      return a.displayName.localeCompare(b.displayName);
    });
    return list;
  } finally {
    cleanup();
  }
}

export async function fetchOpenRouterCredits(params: {
  baseUrl?: string;
  apiKey: string;
  signal?: AbortSignal;
}): Promise<ProviderCreditsSummary | null> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) return null;
  const base = (params.baseUrl || OPENROUTER_BASE_DEFAULT).replace(/\/+$/, "");
  const headers = buildOpenRouterHeaders(apiKey);
  const { signal, cleanup } = withTimeoutSignal(params.signal, 12_000);

  try {
    const res = await smartProviderFetch({
      url: `${base}/credits`,
      method: "GET",
      headers,
      signal,
    });
    if (res.ok) {
      const payload = (await res.json().catch(() => ({}))) as {
        data?: { total_credits?: number; total_usage?: number };
      };
      const total = Number(payload.data?.total_credits ?? NaN);
      const usage = Number(payload.data?.total_usage ?? 0);
      if (Number.isFinite(total)) {
        const remaining = Math.max(0, total - (Number.isFinite(usage) ? usage : 0));
        return {
          totalCredits: total,
          totalUsage: usage,
          remainingCredits: remaining,
          label: `$${remaining.toFixed(2)} remaining ($${usage.toFixed(2)} used)`,
          isFreeTier: total <= 0,
          checkedAtMs: Date.now(),
        };
      }
    }

    // Fallback to /auth/key for standard inference keys
    const keyRes = await smartProviderFetch({
      url: `${base}/auth/key`,
      method: "GET",
      headers,
      signal,
    });
    if (keyRes.ok) {
      const payload = (await keyRes.json().catch(() => ({}))) as {
        data?: {
          limit?: number | null;
          limit_remaining?: number | null;
          usage?: number;
          is_free_tier?: boolean;
        };
      };
      const rem = payload.data?.limit_remaining;
      const usage = Number(payload.data?.usage ?? 0);
      const isFreeTier = Boolean(payload.data?.is_free_tier);
      return {
        totalCredits: typeof payload.data?.limit === "number" ? payload.data.limit : undefined,
        totalUsage: usage,
        remainingCredits: typeof rem === "number" ? rem : undefined,
        isFreeTier,
        label:
          typeof rem === "number"
            ? `$${rem.toFixed(2)} key limit remaining ($${usage.toFixed(2)} used)`
            : isFreeTier
              ? "Free tier key · supports `:free` models"
              : `OpenRouter key verified ($${usage.toFixed(2)} used)`,
        checkedAtMs: Date.now(),
      };
    }
    return null;
  } finally {
    cleanup();
  }
}

export async function executeOpenRouterChat(params: {
  baseUrl?: string;
  apiKey: string;
  modelId: string;
  messages: ProviderChatMessage[];
  systemInstruction: string;
  signal?: AbortSignal;
  options?: GenerateResponseOptions;
}): Promise<{
  reply: string;
  modelId: string;
  rateLimitHeaders: Record<string, string> | null;
}> {
  const base = (params.baseUrl || OPENROUTER_BASE_DEFAULT).replace(/\/+$/, "");
  const url = `${base}/chat/completions`;
  const headers = buildOpenRouterHeaders(params.apiKey, {
    "Content-Type": "application/json",
  });
  const streamRequested = Boolean(params.options?.onStreamText);

  const resolvedRequestModel = (params.modelId || "").trim();
  if (!resolvedRequestModel) {
    throw new ProviderRequestError(
      "No compatible OpenRouter model was selected or discovered yet. Refresh models in Settings.",
      { errorType: "model", statusCode: 400 }
    );
  }
  const { signal, cleanup } = withTimeoutSignal(params.signal, 60_000);
  try {
    const res = await smartProviderFetch({
      url,
      method: "POST",
      headers,
      body: {
        model: resolvedRequestModel,
        messages: [
          { role: "system", content: params.systemInstruction },
          ...params.messages.map((m) => ({
            role: m.role,
            content: buildOpenAIMessageContent(m),
          })),
        ],
        ...(streamRequested ? { stream: true } : {}),
      },
      stream: streamRequested,
      responseMode: streamRequested ? "stream" : "json",
      signal,
    });

    const rateLimitHeaders = extractDocumentedRateLimitHeaders(res.headers);
    if (!res.ok) {
      const errBody = await res.json().catch(async () => await res.text().catch(() => ""));
      throw buildProviderError(
        res.status,
        errBody,
        "OpenRouter request failed.",
        "OpenRouter",
        res.headers
      );
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/event-stream") && res.body) {
      let accumulated = "";
      let resolvedModel = params.modelId;
      await consumeSseStream(res.body, signal, (evt) => {
        if (!evt.data || evt.data === "[DONE]") return;
        try {
          const parsed = JSON.parse(evt.data) as {
            model?: string;
            choices?: Array<{ delta?: { content?: string } }>;
          };
          if (parsed.model) resolvedModel = parsed.model;
          const delta = parsed.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta) {
            accumulated += delta;
            params.options?.onStreamText?.(accumulated, delta);
          }
        } catch {
          // ignore SSE comment/keepalive lines
        }
      });
      const finalReply = accumulated.trim();
      if (!finalReply) {
        throw new ProviderRequestError("OpenRouter stream returned empty output.", {
          errorType: "other",
          rateLimitHeaders,
        });
      }
      return { reply: finalReply, modelId: resolvedModel, rateLimitHeaders };
    }

    const payload = (await res.json().catch(() => ({}))) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const reply = (payload.choices?.[0]?.message?.content || "").trim();
    if (!reply) {
      throw new ProviderRequestError("OpenRouter returned an empty response.", {
        errorType: "other",
        rateLimitHeaders,
      });
    }
    params.options?.onStreamText?.(reply, reply);
    return {
      reply,
      modelId: payload.model || params.modelId,
      rateLimitHeaders,
    };
  } finally {
    cleanup();
  }
}

export async function generateOpenRouterImage(params: {
  baseUrl?: string;
  apiKey: string;
  modelId: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  quality?: ImageQualityTier;
  referenceImage?: { mimeType: string; base64Data: string };
  signal?: AbortSignal;
}): Promise<{ dataUrl: string; mimeType: string; modelId: string }> {
  const base = (params.baseUrl || OPENROUTER_BASE_DEFAULT).replace(/\/+$/, "");
  const headers = buildOpenRouterHeaders(params.apiKey, {
    "Content-Type": "application/json",
  });
  const model = params.modelId.trim();
  if (!model) {
    throw new ProviderRequestError(
      "No compatible OpenRouter image generation model was selected or discovered yet.",
      { errorType: "model", statusCode: 400 }
    );
  }
  if (model.toLowerCase().endsWith(":free") || model === "openrouter/free") {
    throw new ProviderRequestError(
      `"${model}" is a text-only free model on OpenRouter and does not generate images. Switch to an image-capable provider or select Auto (Recommended) with an image-capable gateway model.`,
      { errorType: "unsupported", statusCode: 400 }
    );
  }

  const preferChatModalities =
    model.toLowerCase().includes("gemini") ||
    model.toLowerCase().includes("gpt-5") ||
    Boolean(params.referenceImage?.base64Data);

  const { signal, cleanup } = withTimeoutSignal(params.signal, 60_000);
  try {
    if (!preferChatModalities) {
      const dedicatedRes = await smartProviderFetch({
        url: `${base}/images`,
        method: "POST",
        headers,
        body: {
          model,
          prompt: params.prompt.slice(0, 2000),
          aspect_ratio: params.aspectRatio,
          ...(params.quality === "high" ? { resolution: "2K" } : { resolution: "1K" }),
          stream: false,
        },
        signal,
      });

      if (dedicatedRes.ok) {
        const imgPayload = (await dedicatedRes.json().catch(() => ({}))) as {
          data?: Array<{ b64_json?: string; url?: string }>;
        };
        const first = imgPayload.data?.[0];
        if (first?.b64_json) {
          return {
            dataUrl: `data:image/png;base64,${first.b64_json}`,
            mimeType: "image/png",
            modelId: model,
          };
        }
        if (first?.url) {
          if (first.url.startsWith("data:")) {
            const m = first.url.match(/^data:([^;]+);base64,/);
            return {
              dataUrl: first.url,
              mimeType: m?.[1] || "image/png",
              modelId: model,
            };
          }
          const fetched = await smartProviderFetch({
            url: first.url,
            method: "GET",
            responseMode: "binary_base64",
            useProxy: true,
            signal,
          });
          if (fetched.ok) {
            const bin = (await fetched.json()) as {
              dataUrl?: string;
              mimeType?: string;
            };
            if (bin.dataUrl) {
              return {
                dataUrl: bin.dataUrl,
                mimeType: bin.mimeType || "image/png",
                modelId: model,
              };
            }
          }
        }
      } else if (dedicatedRes.status !== 404 && dedicatedRes.status !== 405 && dedicatedRes.status !== 400) {
        const errBody = await dedicatedRes.json().catch(() => ({}));
        throw buildProviderError(
          dedicatedRes.status,
          errBody,
          "OpenRouter image generation failed.",
          "OpenRouter",
          dedicatedRes.headers
        );
      }
    }

    // OpenRouter Multimodal Chat Completions image output (required for Gemini/GPT-5 image models)
    const userContent = params.referenceImage?.base64Data
      ? [
          { type: "text", text: params.prompt.slice(0, 2000) },
          {
            type: "image_url",
            image_url: {
              url: `data:${params.referenceImage.mimeType};base64,${params.referenceImage.base64Data}`,
            },
          },
        ]
      : params.prompt.slice(0, 2000);

    const chatRes = await smartProviderFetch({
      url: `${base}/chat/completions`,
      method: "POST",
      headers,
      body: {
        model,
        messages: [{ role: "user", content: userContent }],
        modalities: ["image", "text"],
        image_config: { aspect_ratio: params.aspectRatio },
      },
      signal,
    });

    const payload = (await chatRes.json().catch(() => ({}))) as {
      choices?: Array<{
        message?: {
          images?: Array<{ image_url?: { url?: string }; url?: string }>;
          content?: Array<{ type?: string; image_url?: { url?: string } }> | string;
        };
      }>;
    };

    if (!chatRes.ok) {
      throw buildProviderError(
        chatRes.status,
        payload,
        "OpenRouter multimodal image generation failed.",
        "OpenRouter",
        chatRes.headers
      );
    }

    const msg = payload.choices?.[0]?.message;
    const candidateUrl =
      msg?.images?.[0]?.image_url?.url ||
      msg?.images?.[0]?.url ||
      (Array.isArray(msg?.content)
        ? msg?.content.find((c) => c.image_url?.url)?.image_url?.url
        : undefined);

    if (!candidateUrl) {
      throw new ProviderRequestError(
        "OpenRouter model responded without generated image data.",
        { errorType: "other" }
      );
    }

    if (candidateUrl.startsWith("data:")) {
      const m = candidateUrl.match(/^data:([^;]+);base64,/);
      return {
        dataUrl: candidateUrl,
        mimeType: m?.[1] || "image/png",
        modelId: model,
      };
    }

    const downloaded = await smartProviderFetch({
      url: candidateUrl,
      method: "GET",
      responseMode: "binary_base64",
      useProxy: true,
      signal,
    });
    if (!downloaded.ok) {
      throw new Error(`Failed to fetch OpenRouter image asset (HTTP ${downloaded.status}).`);
    }
    const asset = (await downloaded.json()) as {
      dataUrl?: string;
      mimeType?: string;
    };
    if (!asset.dataUrl) {
      throw new Error("Empty image data fetched from OpenRouter URL.");
    }
    return {
      dataUrl: asset.dataUrl,
      mimeType: asset.mimeType || "image/png",
      modelId: model,
    };
  } finally {
    cleanup();
  }
}

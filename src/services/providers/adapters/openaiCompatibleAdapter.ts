import type {
  ApiProtocolId,
  BuiltInProviderId,
  ImageAspectRatio,
  ImageQualityTier,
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
  uint8ArrayToBase64,
  withTimeoutSignal,
} from "../universalHttp";

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

export function resolveOpenAIEndpointUrl(
  baseUrl: string,
  suffix:
    | "/chat/completions"
    | "/responses"
    | "/images/generations"
    | "/images/edits"
    | "/models"
    | "/embeddings"
    | "/audio/transcriptions"
    | "/audio/speech"
): string {
  const clean = normalizeBaseUrl(baseUrl);
  if (clean.endsWith(suffix)) return clean;
  if (clean.endsWith("/chat/completions") && suffix !== "/chat/completions") {
    return `${clean.slice(0, -"/chat/completions".length)}${suffix}`;
  }
  if (clean.endsWith("/responses") && suffix !== "/responses") {
    return `${clean.slice(0, -"/responses".length)}${suffix}`;
  }
  return `${clean}${suffix}`;
}

export function isOpenAIReasoningModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return (
    /^o\d+(?:$|-)/.test(lower) ||
    lower.includes("deepseek-reasoner") ||
    lower.includes("deepseek-r1") ||
    lower.includes("qwq") ||
    lower.includes("magistral") ||
    lower.includes("gpt-5")
  );
}

export function isOpenAIIncompatibleChatToken(lower: string): boolean {
  return [
    "embed",
    "whisper",
    "tts",
    "dall-e",
    "gpt-image",
    "sora",
    "moderation",
    "realtime",
    "transcribe",
    "guard",
    "safeguard",
    "rerank",
    "babbage",
    "davinci",
    "curie",
    "ada",
  ].some((t) => lower.includes(t));
}

export function buildOpenAIMessageContent(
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
        "Binary PDF inline analysis is not directly supported by this OpenAI-compatible chat endpoint. Use Gemini or Anthropic for binary PDFs, or attach extracted text/code files.",
        { errorType: "unsupported", statusCode: 400 }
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

export interface OpenAIModelsPayload {
  data?: Array<{
    id?: string;
    owned_by?: string;
    context_window?: number;
    context_length?: number;
    active?: boolean;
    architecture?: {
      input_modalities?: string[];
      output_modalities?: string[];
    };
    input_modalities?: string[];
    output_modalities?: string[];
    supported_parameters?: string[];
    capabilities?: Partial<{
      chat: boolean;
      reasoning: boolean;
      vision: boolean;
      image_generation: boolean;
      image_editing: boolean;
      document_analysis: boolean;
      stt: boolean;
      tts: boolean;
      realtime_voice: boolean;
      video: boolean;
      embeddings: boolean;
      streaming: boolean;
    }>;
  }>;
}

export function parseOpenAICompatibleModelsPayload(params: {
  payload: OpenAIModelsPayload;
  providerType: BuiltInProviderId;
  providerInstanceId?: string;
}): UniversalModelRecord[] {
  const items = Array.isArray(params.payload?.data) ? params.payload.data : [];
  return items
    .filter((m) => m && typeof m.id === "string" && m.id.trim().length > 0 && m.active !== false)
    .map((m) => {
      const id = m.id!.trim();
      const lower = id.toLowerCase();
      const inputModsRaw = m.architecture?.input_modalities || m.input_modalities;
      const outputModsRaw = m.architecture?.output_modalities || m.output_modalities;
      const inputMods = Array.isArray(inputModsRaw)
        ? inputModsRaw.map((x) => String(x).toLowerCase())
        : undefined;
      const outputMods = Array.isArray(outputModsRaw)
        ? outputModsRaw.map((x) => String(x).toLowerCase())
        : undefined;
      const explicitCaps = m.capabilities;
      const supportedParams = Array.isArray(m.supported_parameters)
        ? m.supported_parameters.map((x) => String(x).toLowerCase())
        : undefined;

      const isImageGen =
        explicitCaps?.image_generation ??
        (outputMods
          ? outputMods.includes("image")
          : lower.includes("dall-e") ||
            lower.includes("gpt-image") ||
            lower.includes("flux") ||
            lower.includes("stable-diffusion") ||
            lower.includes("sdxl"));
      const isStt =
        explicitCaps?.stt ??
        (lower.includes("whisper") || lower.includes("transcribe"));
      const isTts =
        explicitCaps?.tts ??
        (lower.includes("tts") || lower.includes("orpheus") || lower.includes("playai"));
      const isRealtime =
        explicitCaps?.realtime_voice ?? lower.includes("realtime");
      const isEmbed =
        explicitCaps?.embeddings ??
        (outputMods
          ? outputMods.includes("embeddings")
          : lower.includes("embed") || lower.includes("bge-"));
      const isChat =
        explicitCaps?.chat ??
        (outputMods
          ? outputMods.includes("text") && !isEmbed
          : !isImageGen &&
            !isStt &&
            !isTts &&
            !isEmbed &&
            !isRealtime &&
            !isOpenAIIncompatibleChatToken(lower));
      // Unknown vision/document/reasoning modalities default to false unless metadata or verified provider tokens indicate support
      const isVision =
        explicitCaps?.vision ??
        (inputMods
          ? inputMods.includes("image")
          : isChat &&
            (lower.includes("vision") ||
              lower.includes("4o") ||
              lower.includes("4.1") ||
              lower.includes("4.5") ||
              lower.includes("pixtral") ||
              lower.includes("llama-4") ||
              lower.includes("-vl")));
      const isReasoning =
        explicitCaps?.reasoning ??
        (supportedParams
          ? supportedParams.includes("reasoning") ||
            supportedParams.includes("include_reasoning")
          : isChat && isOpenAIReasoningModel(lower));
      const isDocAnalysis =
        explicitCaps?.document_analysis ??
        (inputMods ? inputMods.includes("file") || inputMods.includes("pdf") : false);
      const isStreaming = explicitCaps?.streaming ?? isChat;
      const isVideo =
        explicitCaps?.video ??
        (inputMods ? inputMods.includes("video") : false);

      return {
        id,
        displayName: id,
        providerType: params.providerType,
        providerInstanceId: params.providerInstanceId,
        contextWindow: m.context_window || m.context_length,
        capabilities: {
          chat: Boolean(isChat),
          reasoning: Boolean(isReasoning),
          image_generation: Boolean(isImageGen),
          image_understanding: Boolean(isVision),
          image_editing: Boolean(explicitCaps?.image_editing ?? false),
          vision: Boolean(isVision),
          stt: Boolean(isStt),
          tts: Boolean(isTts),
          realtime_voice: Boolean(isRealtime),
          video: Boolean(isVideo),
          embeddings: Boolean(isEmbed),
          document_analysis: Boolean(isDocAnalysis),
          streaming: Boolean(isStreaming),
        },
        pricingTier: lower.includes(":free") ? "free" : "unknown",
        inputModalities:
          inputMods ||
          (isVision ? ["text", "image"] : isStt ? ["audio"] : ["text"]),
        outputModalities:
          outputMods ||
          (isImageGen ? ["image"] : isEmbed ? ["embeddings"] : ["text"]),
        discovered: true,
        source: "discovered",
        isAvailable: true,
      } satisfies UniversalModelRecord;
    });
}

export async function discoverOpenAICompatibleModels(params: {
  baseUrl: string;
  apiKey?: string;
  providerType: BuiltInProviderId;
  providerInstanceId?: string;
  providerName: string;
  extraHeaders?: Record<string, string>;
  useProxy?: boolean;
  signal?: AbortSignal;
}): Promise<UniversalModelRecord[]> {
  const url = resolveOpenAIEndpointUrl(params.baseUrl, "/models");
  const headers: Record<string, string> = {
    ...(params.extraHeaders || {}),
  };
  if (params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const { signal, cleanup } = withTimeoutSignal(params.signal, 18_000);
  try {
    const res = await smartProviderFetch({
      url,
      method: "GET",
      headers,
      useProxy: params.useProxy,
      signal,
    });

    const payload = (await res.json().catch(() => ({}))) as OpenAIModelsPayload;

    if (!res.ok) {
      throw buildProviderError(
        res.status,
        payload,
        `Failed to discover ${params.providerName} models.`,
        params.providerName,
        res.headers
      );
    }

    return parseOpenAICompatibleModelsPayload({
      payload,
      providerType: params.providerType,
      providerInstanceId: params.providerInstanceId,
    });
  } finally {
    cleanup();
  }
}

export async function executeOpenAICompatibleChat(params: {
  baseUrl: string;
  apiKey?: string;
  providerName: string;
  modelId: string;
  protocol?: ApiProtocolId;
  messages: ProviderChatMessage[];
  systemInstruction: string;
  extraHeaders?: Record<string, string>;
  useProxy?: boolean;
  signal?: AbortSignal;
  options?: GenerateResponseOptions;
}): Promise<{
  reply: string;
  modelId: string;
  rateLimitHeaders: Record<string, string> | null;
}> {
  const useResponsesApi = params.protocol === "openai_responses";
  const url = resolveOpenAIEndpointUrl(
    params.baseUrl,
    useResponsesApi ? "/responses" : "/chat/completions"
  );

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(params.extraHeaders || {}),
  };
  if (params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const streamRequested = Boolean(params.options?.onStreamText);

  const requestBody: Record<string, unknown> = useResponsesApi
    ? {
        model: params.modelId,
        instructions: params.systemInstruction,
        input: params.messages.map((m) => ({
          role: m.role,
          content:
            typeof buildOpenAIMessageContent(m) === "string"
              ? m.content
              : (buildOpenAIMessageContent(m) as Array<Record<string, unknown>>).map(
                  (part) =>
                    part.type === "image_url"
                      ? {
                          type: "input_image",
                          image_url: (part.image_url as { url: string }).url,
                        }
                      : { type: "input_text", text: String(part.text || "") }
                ),
        })),
        ...(streamRequested ? { stream: true } : {}),
      }
    : {
        model: params.modelId,
        messages: [
          { role: "system", content: params.systemInstruction },
          ...params.messages.map((m) => ({
            role: m.role,
            content: buildOpenAIMessageContent(m),
          })),
        ],
        ...(isOpenAIReasoningModel(params.modelId) ? {} : { temperature: 0.7 }),
        ...(streamRequested ? { stream: true } : {}),
      };

  const { signal, cleanup } = withTimeoutSignal(params.signal, 55_000);
  try {
    const res = await smartProviderFetch({
      url,
      method: "POST",
      headers,
      body: requestBody,
      stream: streamRequested,
      responseMode: streamRequested ? "stream" : "json",
      useProxy: params.useProxy,
      signal,
    });

    const rateLimitHeaders = extractDocumentedRateLimitHeaders(res.headers);

    if (!res.ok) {
      const errBody = await res.json().catch(async () => await res.text().catch(() => ""));
      throw buildProviderError(
        res.status,
        errBody,
        `Failed to generate response from ${params.providerName}.`,
        params.providerName,
        res.headers
      );
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/event-stream") && res.body) {
      let accumulated = "";
      await consumeSseStream(res.body, signal, (evt) => {
        if (!evt.data || evt.data === "[DONE]") return;
        try {
          const parsed = JSON.parse(evt.data) as Record<string, unknown>;
          if (useResponsesApi) {
            if (
              parsed.type === "response.output_text.delta" &&
              typeof parsed.delta === "string"
            ) {
              accumulated += parsed.delta;
              params.options?.onStreamText?.(accumulated, parsed.delta);
            } else if (
              parsed.type === "response.completed" &&
              parsed.response &&
              typeof parsed.response === "object"
            ) {
              const respObj = parsed.response as { output_text?: string };
              if (!accumulated && respObj.output_text) {
                accumulated = respObj.output_text;
                params.options?.onStreamText?.(accumulated, accumulated);
              }
            }
            return;
          }

          const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
          const delta = (choices[0] as { delta?: { content?: string; reasoning?: string } } | undefined)?.delta;
          const textDelta = typeof delta?.content === "string" ? delta.content : "";
          if (textDelta) {
            accumulated += textDelta;
            params.options?.onStreamText?.(accumulated, textDelta);
          }
        } catch {
          // Ignore malformed keepalive SSE chunk
        }
      });

      const finalReply = accumulated.trim();
      if (!finalReply) {
        throw new ProviderRequestError(
          `${params.providerName} stream completed without output.`,
          { errorType: "other", rateLimitHeaders }
        );
      }
      return { reply: finalReply, modelId: params.modelId, rateLimitHeaders };
    }

    const payload = (await res.json().catch(() => ({}))) as {
      output_text?: string;
      output?: Array<{ content?: Array<{ text?: string }> }>;
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; text?: string }> | null;
          reasoning_content?: string;
        };
      }>;
    };

    let reply = "";
    if (useResponsesApi) {
      if (typeof payload.output_text === "string") {
        reply = payload.output_text;
      } else if (Array.isArray(payload.output)) {
        reply = payload.output
          .flatMap((o) => o.content || [])
          .map((c) => c.text || "")
          .join("");
      }
    } else {
      const msgContent = payload.choices?.[0]?.message?.content;
      if (typeof msgContent === "string") {
        reply = msgContent;
      } else if (Array.isArray(msgContent)) {
        reply = msgContent.map((p) => p.text || "").join("");
      }
    }

    const cleanReply = reply.trim();
    if (!cleanReply) {
      throw new ProviderRequestError(
        `${params.providerName} returned an empty response. Please retry.`,
        { errorType: "other", rateLimitHeaders }
      );
    }
    params.options?.onStreamText?.(cleanReply, cleanReply);
    return { reply: cleanReply, modelId: params.modelId, rateLimitHeaders };
  } finally {
    cleanup();
  }
}

function mapAspectRatioToOpenAISize(
  ratio: ImageAspectRatio,
  quality: ImageQualityTier,
  modelId: string
): string {
  const lower = modelId.toLowerCase();
  if (lower.includes("gpt-image")) {
    if (ratio === "3:4" || ratio === "9:16") return "1024x1536";
    if (ratio === "4:3" || ratio === "16:9") return "1536x1024";
    return "1024x1024";
  }
  if (lower.includes("dall-e-3")) {
    if (ratio === "3:4" || ratio === "9:16") return "1024x1792";
    if (ratio === "4:3" || ratio === "16:9") return "1792x1024";
    return "1024x1024";
  }
  if (quality === "fast" && ratio === "1:1") return "512x512";
  if (ratio === "3:4" || ratio === "9:16") return "768x1024";
  if (ratio === "4:3" || ratio === "16:9") return "1024x768";
  return "1024x1024";
}

export async function executeOpenAICompatibleImageGen(params: {
  baseUrl: string;
  apiKey: string;
  providerName: string;
  modelId: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  quality: ImageQualityTier;
  numberOfImages?: number;
  referenceImage?: { mimeType: string; base64Data: string };
  extraHeaders?: Record<string, string>;
  useProxy?: boolean;
  signal?: AbortSignal;
}): Promise<{
  dataUrl: string;
  mimeType: string;
  modelId: string;
  images?: Array<{ dataUrl: string; mimeType: string }>;
}> {
  const isEdit = Boolean(params.referenceImage?.base64Data) && !params.baseUrl.includes("together.xyz");
  const url = resolveOpenAIEndpointUrl(
    params.baseUrl,
    isEdit ? "/images/edits" : "/images/generations"
  );

  const headers: Record<string, string> = {
    ...(params.apiKey.trim() ? { Authorization: `Bearer ${params.apiKey.trim()}` } : {}),
    ...(params.extraHeaders || {}),
  };

  const size = mapAspectRatioToOpenAISize(
    params.aspectRatio,
    params.quality,
    params.modelId
  );

  const count = Math.min(
    Math.max(Number(params.numberOfImages) || 1, 1),
    params.modelId.toLowerCase().includes("dall-e-3") ? 1 : 4
  );

  const { signal, cleanup } = withTimeoutSignal(params.signal, 60_000);
  try {
    let body: Record<string, unknown> | FormData;
    if (isEdit && params.referenceImage) {
      const form = new FormData();
      form.set("model", params.modelId);
      form.set("prompt", params.prompt.slice(0, 2000));
      form.set("size", size);
      if (count > 1) form.set("n", String(count));
      const binStr = atob(params.referenceImage.base64Data);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i += 1) bytes[i] = binStr.charCodeAt(i);
      form.set(
        "image",
        new Blob([bytes], { type: params.referenceImage.mimeType || "image/png" }),
        "reference.png"
      );
      body = form;
    } else {
      const isGptImage = params.modelId.toLowerCase().includes("gpt-image");
      const isTogether = params.baseUrl.includes("together.xyz");
      body = {
        model: params.modelId,
        prompt: params.prompt.slice(0, 2000),
        n: count,
        ...(isTogether
          ? {
              width: Number(size.split("x")[0]) || 1024,
              height: Number(size.split("x")[1]) || 1024,
              steps: params.quality === "fast" ? 4 : 8,
              response_format: "b64_json",
            }
          : isGptImage
            ? {
                size,
                quality:
                  params.quality === "fast"
                    ? "low"
                    : params.quality === "high"
                      ? "high"
                      : "medium",
              }
            : {
                size,
                response_format: "b64_json",
              }),
      };
    }

    const res = await smartProviderFetch({
      url,
      method: "POST",
      headers,
      body,
      useProxy: params.useProxy && !(body instanceof FormData),
      signal,
    });

    const payload = (await res.json().catch(() => ({}))) as {
      data?: Array<{ b64_json?: string; url?: string }>;
    };

    if (!res.ok) {
      throw buildProviderError(
        res.status,
        payload,
        `${params.providerName} image generation failed.`,
        params.providerName,
        res.headers
      );
    }

    const collected: Array<{ dataUrl: string; mimeType: string }> = [];
    for (const item of payload.data || []) {
      if (item?.b64_json) {
        collected.push({
          dataUrl: `data:image/png;base64,${item.b64_json}`,
          mimeType: "image/png",
        });
      } else if (item?.url) {
        if (item.url.startsWith("data:")) {
          const m = item.url.match(/^data:([^;]+);base64,/);
          collected.push({
            dataUrl: item.url,
            mimeType: m?.[1] || "image/png",
          });
        } else {
          const imgResp = await smartProviderFetch({
            url: item.url,
            method: "GET",
            responseMode: "binary_base64",
            useProxy: true,
            signal,
          });
          if (!imgResp.ok) {
            throw new Error(`Failed to fetch generated image URL (HTTP ${imgResp.status}).`);
          }
          const imgData = (await imgResp.json().catch(() => null)) as {
            dataUrl?: string;
            mimeType?: string;
          } | null;
          if (imgData?.dataUrl) {
            collected.push({
              dataUrl: imgData.dataUrl,
              mimeType: imgData.mimeType || "image/png",
            });
          }
        }
      }
    }

    if (collected.length > 0) {
      return {
        dataUrl: collected[0].dataUrl,
        mimeType: collected[0].mimeType,
        modelId: params.modelId,
        images: collected,
      };
    }

    throw new ProviderRequestError(
      `${params.providerName} did not return image bytes.`,
      { errorType: "other" }
    );
  } finally {
    cleanup();
  }
}

export async function createOpenAICompatibleEmbeddings(params: {
  baseUrl: string;
  apiKey: string;
  providerName: string;
  modelId: string;
  input: string | string[];
  useProxy?: boolean;
  signal?: AbortSignal;
}): Promise<{ vectors: number[][]; modelId: string }> {
  const url = resolveOpenAIEndpointUrl(params.baseUrl, "/embeddings");
  const { signal, cleanup } = withTimeoutSignal(params.signal, 25_000);
  try {
    const res = await smartProviderFetch({
      url,
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey.trim()}`,
        "Content-Type": "application/json",
      },
      body: { model: params.modelId, input: params.input },
      useProxy: params.useProxy,
      signal,
    });
    const payload = (await res.json().catch(() => ({}))) as {
      data?: Array<{ embedding?: number[] }>;
    };
    if (!res.ok) {
      throw buildProviderError(
        res.status,
        payload,
        `${params.providerName} embeddings request failed.`,
        params.providerName,
        res.headers
      );
    }
    const vectors = (payload.data || [])
      .map((d) => d.embedding)
      .filter((v): v is number[] => Array.isArray(v));
    return { vectors, modelId: params.modelId };
  } finally {
    cleanup();
  }
}

export function resolveAudioUploadFilename(mimeType: string): string {
  const lower = (mimeType || "").toLowerCase();
  if (lower.includes("mp4") || lower.includes("m4a") || lower.includes("aac")) {
    return "recording.m4a";
  }
  if (lower.includes("ogg")) return "recording.ogg";
  if (lower.includes("wav")) return "recording.wav";
  if (lower.includes("mpeg") || lower.includes("mp3")) return "recording.mp3";
  return "recording.webm";
}

export async function transcribeOpenAICompatibleAudio(params: {
  baseUrl: string;
  apiKey: string;
  providerName: string;
  modelId: string;
  audioBlob: Blob;
  language?: string;
  signal?: AbortSignal;
}): Promise<{ text: string; modelId: string }> {
  const url = resolveOpenAIEndpointUrl(params.baseUrl, "/audio/transcriptions");
  const form = new FormData();
  form.set("file", params.audioBlob, resolveAudioUploadFilename(params.audioBlob.type));
  form.set("model", params.modelId);
  if (params.language) form.set("language", params.language);

  const { signal, cleanup } = withTimeoutSignal(params.signal, 45_000);
  try {
    const res = await smartProviderFetch({
      url,
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey.trim()}`,
      },
      body: form,
      useProxy: false,
      signal,
    });
    const payload = (await res.json().catch(() => ({}))) as { text?: string };
    if (!res.ok) {
      throw buildProviderError(
        res.status,
        payload,
        `${params.providerName} audio transcription failed.`,
        params.providerName,
        res.headers
      );
    }
    return { text: (payload.text || "").trim(), modelId: params.modelId };
  } finally {
    cleanup();
  }
}

export async function synthesizeOpenAICompatibleTts(params: {
  baseUrl: string;
  apiKey: string;
  providerName: string;
  modelId?: string;
  voice?: string;
  text: string;
  speed?: number;
  signal?: AbortSignal;
}): Promise<{ audioDataUrl: string; mimeType: string }> {
  const modelId = (params.modelId || "").trim();
  if (!modelId) {
    throw new ProviderRequestError(
      `No compatible TTS model was selected or discovered for ${params.providerName}.`,
      { errorType: "model", statusCode: 400 }
    );
  }
  const url = resolveOpenAIEndpointUrl(params.baseUrl, "/audio/speech");
  const { signal, cleanup } = withTimeoutSignal(params.signal, 35_000);
  try {
    const res = await smartProviderFetch({
      url,
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey.trim()}`,
        "Content-Type": "application/json",
      },
      body: {
        model: modelId,
        voice: params.voice || "alloy",
        input: params.text.slice(0, 1500),
        speed: Math.min(Math.max(params.speed || 1.0, 0.7), 1.5),
        response_format: "mp3",
      },
      responseMode: "binary_base64",
      useProxy: false,
      signal,
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw buildProviderError(
        res.status,
        errBody,
        `${params.providerName} TTS failed.`,
        params.providerName,
        res.headers
      );
    }
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("application/json")) {
      const proxyData = (await res.json()) as {
        dataUrl?: string;
        mimeType?: string;
      };
      if (proxyData.dataUrl) {
        return {
          audioDataUrl: proxyData.dataUrl,
          mimeType: proxyData.mimeType || "audio/mpeg",
        };
      }
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      audioDataUrl: `data:audio/mpeg;base64,${uint8ArrayToBase64(bytes)}`,
      mimeType: "audio/mpeg",
    };
  } finally {
    cleanup();
  }
}

import type {
  CustomHttpProtocolConfig,
  ImageAspectRatio,
  ImageQualityTier,
  UniversalModelRecord,
} from "../../../types/jarvis";
import {
  ProviderRequestError,
  type GenerateResponseOptions,
  type ProviderChatMessage,
} from "../types";
import {
  buildProviderError,
  extractJsonPathValue,
  readProxyOrDirectBinaryDataUrl,
  smartProviderFetch,
  withTimeoutSignal,
} from "../universalHttp";
import { executeOpenAICompatibleChat } from "./openaiCompatibleAdapter";

function mapRatioToDimensions(
  ratio: ImageAspectRatio,
  quality: ImageQualityTier
): { width: number; height: number } {
  if (quality === "fast") {
    switch (ratio) {
      case "4:3":
        return { width: 640, height: 512 };
      case "3:4":
        return { width: 512, height: 640 };
      case "16:9":
        return { width: 768, height: 448 };
      case "9:16":
        return { width: 448, height: 768 };
      default:
        return { width: 512, height: 512 };
    }
  }
  switch (ratio) {
    case "4:3":
      return { width: 1024, height: 768 };
    case "3:4":
      return { width: 768, height: 1024 };
    case "16:9":
      return { width: 1024, height: 576 };
    case "9:16":
      return { width: 576, height: 1024 };
    default:
      return { width: 1024, height: 1024 };
  }
}

export async function generateHuggingFaceImage(params: {
  apiKey: string;
  modelId: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  quality: ImageQualityTier;
  signal?: AbortSignal;
}): Promise<{ dataUrl: string; mimeType: string; modelId: string }> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new ProviderRequestError(
      "Hugging Face token is missing. Add your hf_... token in Settings > AI Providers & Models.",
      { errorType: "auth", statusCode: 401 }
    );
  }
  const model = params.modelId.trim();
  if (!model) {
    throw new ProviderRequestError(
      "No compatible Hugging Face image model was discovered. Refresh models in Settings > API Configuration.",
      { errorType: "model", statusCode: 400 }
    );
  }
  const url = `https://router.huggingface.co/hf-inference/models/${encodeURIComponent(
    model
  ).replace(/%2F/gi, "/")}`;
  const { width, height } = mapRatioToDimensions(params.aspectRatio, params.quality);

  const { signal, cleanup } = withTimeoutSignal(params.signal, 60_000);
  try {
    const res = await smartProviderFetch({
      url,
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: {
        inputs: params.prompt.slice(0, 2000),
        parameters: { width, height },
      },
      responseMode: "binary_base64",
      useProxy: true,
      signal,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw buildProviderError(
        res.status,
        errBody,
        "Hugging Face image generation failed.",
        "Hugging Face",
        res.headers
      );
    }

    const bin = await readProxyOrDirectBinaryDataUrl(res);
    return {
      dataUrl: bin.dataUrl,
      mimeType: bin.mimeType,
      modelId: model,
    };
  } finally {
    cleanup();
  }
}

export async function discoverPollinationsImageModels(params?: {
  apiKey?: string;
  providerInstanceId?: string;
  signal?: AbortSignal;
}): Promise<UniversalModelRecord[]> {
  const { signal, cleanup } = withTimeoutSignal(params?.signal, 15_000);
  try {
    const res = await smartProviderFetch({
      url: "https://gen.pollinations.ai/image/models",
      method: "GET",
      headers: params?.apiKey?.trim()
        ? { Authorization: `Bearer ${params.apiKey.trim()}` }
        : {},
      signal,
    });
    if (!res.ok) {
      throw buildProviderError(
        res.status,
        {},
        "Failed to discover Pollinations image models.",
        "Pollinations",
        res.headers
      );
    }
    const items = (await res.json().catch(() => [])) as Array<{
      name?: string;
      description?: string;
      paid_only?: boolean;
      pricing?: { currency?: string };
    }>;
    if (!Array.isArray(items)) return [];
    return items
      .filter((m) => m && typeof m.name === "string")
      .map((m) => ({
        id: m.name!,
        displayName: `${m.name!}${m.description ? ` · ${m.description}` : ""}`,
        providerType: "pollinations",
        providerInstanceId: params?.providerInstanceId,
        description: m.description,
        capabilities: {
          chat: false,
          reasoning: false,
          image_generation: true,
          vision: false,
          stt: false,
          tts: false,
          video: false,
          embeddings: false,
        },
        pricingTier: m.paid_only ? "paid" : "paid",
        pricingSummary: "Pollinations API key required (enter.pollinations.ai)",
        inputModalities: ["text"],
        outputModalities: ["image"],
        discovered: true,
      }));
  } finally {
    cleanup();
  }
}

export async function generatePollinationsImage(params: {
  apiKey: string;
  modelId: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  quality: ImageQualityTier;
  signal?: AbortSignal;
}): Promise<{ dataUrl: string; mimeType: string; modelId: string }> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new ProviderRequestError(
      "Pollinations API key required. Get a Pollen key at enter.pollinations.ai/keys and add it in Settings > AI Providers & Models.",
      { errorType: "auth", statusCode: 401 }
    );
  }
  const model = params.modelId.trim() || "flux";
  const { width, height } = mapRatioToDimensions(params.aspectRatio, params.quality);
  const encodedPrompt = encodeURIComponent(params.prompt.slice(0, 1200));
  const url = `https://gen.pollinations.ai/image/${encodedPrompt}?model=${encodeURIComponent(
    model
  )}&width=${width}&height=${height}&nologo=true`;

  const { signal, cleanup } = withTimeoutSignal(params.signal, 60_000);
  try {
    const res = await smartProviderFetch({
      url,
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      responseMode: "binary_base64",
      useProxy: true,
      signal,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw buildProviderError(
        res.status,
        errBody,
        "Pollinations image generation failed.",
        "Pollinations",
        res.headers
      );
    }

    const bin = await readProxyOrDirectBinaryDataUrl(res);
    return {
      dataUrl: bin.dataUrl,
      mimeType: bin.mimeType,
      modelId: model,
    };
  } finally {
    cleanup();
  }
}

export async function executeCloudflareWorkersChat(params: {
  accountId?: string;
  apiKey?: string;
  modelId: string;
  messages: ProviderChatMessage[];
  systemInstruction: string;
  signal?: AbortSignal;
  options?: GenerateResponseOptions;
}): Promise<{ reply: string; modelId: string }> {
  const model = params.modelId.trim();
  if (!model) {
    throw new ProviderRequestError(
      "No compatible Cloudflare Workers AI chat model was selected or discovered yet.",
      { errorType: "model", statusCode: 400 }
    );
  }
  const hasByok = Boolean(params.accountId?.trim() && params.apiKey?.trim());

  if (hasByok) {
    const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
      params.accountId!.trim()
    )}/ai/v1`;
    const res = await executeOpenAICompatibleChat({
      baseUrl,
      apiKey: params.apiKey!.trim(),
      providerName: "Cloudflare Workers AI",
      modelId: model,
      messages: params.messages,
      systemInstruction: params.systemInstruction,
      useProxy: true,
      signal: params.signal,
      options: params.options,
    });
    return { reply: res.reply, modelId: res.modelId };
  }

  // Server-managed Cloudflare env chat route through universal proxy
  const { signal, cleanup } = withTimeoutSignal(params.signal, 45_000);
  try {
    const res = await smartProviderFetch({
      url: "https://api.cloudflare.com/client/v4",
      method: "POST",
      serverAuthKind: "cloudflare_env",
      cloudflareModelId: model,
      body: {
        messages: [
          { role: "system", content: params.systemInstruction },
          ...params.messages.map((m) => ({ role: m.role, content: m.content })),
        ],
      },
      signal,
    });

    const payload = (await res.json().catch(() => ({}))) as {
      result?: { response?: string };
      choices?: Array<{ message?: { content?: string } }>;
    };
    if (!res.ok) {
      throw buildProviderError(
        res.status,
        payload,
        "Cloudflare Workers AI chat request failed.",
        "Cloudflare Workers AI",
        res.headers
      );
    }

    const reply = (
      payload.result?.response ||
      payload.choices?.[0]?.message?.content ||
      ""
    ).trim();
    if (!reply) {
      throw new ProviderRequestError(
        "Cloudflare Workers AI returned an empty response.",
        { errorType: "other" }
      );
    }
    params.options?.onStreamText?.(reply, reply);
    return { reply, modelId: model };
  } finally {
    cleanup();
  }
}

function interpolateTemplate(
  rawTemplate: string,
  vars: Record<string, string>
): unknown {
  let populated = rawTemplate;
  for (const [k, v] of Object.entries(vars)) {
    const jsonEscaped = JSON.stringify(v).slice(1, -1);
    populated = populated.replaceAll(`{{${k}}}`, jsonEscaped);
  }
  try {
    return JSON.parse(populated);
  } catch {
    return populated;
  }
}

export async function executeCustomHttpRequest(params: {
  config: CustomHttpProtocolConfig;
  apiKey?: string;
  providerName: string;
  modelId: string;
  prompt: string;
  systemInstruction?: string;
  messages?: ProviderChatMessage[];
  signal?: AbortSignal;
}): Promise<{
  text?: string;
  dataUrl?: string;
  mimeType?: string;
}> {
  const { config } = params;
  const endpoint = new URL(config.endpointUrl.trim());
  const headers: Record<string, string> = {
    ...(config.extraHeaders || {}),
  };

  const trimmedKey = (params.apiKey || "").trim();
  if (trimmedKey) {
    if (config.authType === "bearer") {
      headers.Authorization = `Bearer ${trimmedKey}`;
    } else if (config.authType === "header") {
      headers[config.authHeaderName?.trim() || "x-api-key"] = trimmedKey;
    } else if (config.authType === "query") {
      endpoint.searchParams.set(
        config.authQueryParam?.trim() || "api_key",
        trimmedKey
      );
    }
  }

  const body =
    config.method === "GET"
      ? undefined
      : interpolateTemplate(config.requestTemplateJson || '{"prompt":"{{prompt}}","model":"{{model}}"}', {
          prompt: params.prompt,
          model: params.modelId,
          system: params.systemInstruction || "",
        });

  const responseMode =
    config.responseKind === "image_binary" ? "binary_base64" : "json";

  const { signal, cleanup } = withTimeoutSignal(params.signal, 55_000);
  try {
    const res = await smartProviderFetch({
      url: endpoint.toString(),
      method: config.method || "POST",
      headers,
      body,
      responseMode,
      useProxy: true,
      signal,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(async () => await res.text().catch(() => ""));
      throw buildProviderError(
        res.status,
        errBody,
        `${params.providerName} HTTP request failed.`,
        params.providerName,
        res.headers
      );
    }

    if (config.responseKind === "image_binary") {
      const bin = await readProxyOrDirectBinaryDataUrl(res);
      return { dataUrl: bin.dataUrl, mimeType: bin.mimeType };
    }

    const jsonPayload = await res.json().catch(() => null);
    if (config.responseKind === "image_json") {
      const val = extractJsonPathValue(
        jsonPayload,
        config.responseImagePath || "data[0].b64_json"
      );
      if (typeof val !== "string" || !val.trim()) {
        throw new ProviderRequestError(
          `${params.providerName} response did not match image JSONPath "${config.responseImagePath || "data[0].b64_json"}".`,
          { errorType: "other" }
        );
      }
      const trimmedVal = val.trim();
      if (trimmedVal.startsWith("data:")) {
        const m = trimmedVal.match(/^data:([^;]+);base64,/);
        return { dataUrl: trimmedVal, mimeType: m?.[1] || "image/png" };
      }
      if (trimmedVal.startsWith("https://")) {
        const fetched = await smartProviderFetch({
          url: trimmedVal,
          method: "GET",
          responseMode: "binary_base64",
          useProxy: true,
          signal,
        });
        const bin = await readProxyOrDirectBinaryDataUrl(fetched);
        return { dataUrl: bin.dataUrl, mimeType: bin.mimeType };
      }
      return {
        dataUrl: `data:image/png;base64,${trimmedVal}`,
        mimeType: "image/png",
      };
    }

    const extracted = extractJsonPathValue(
      jsonPayload,
      config.responseTextPath || "choices[0].message.content"
    );
    const text =
      typeof extracted === "string"
        ? extracted.trim()
        : extracted !== undefined && extracted !== null
          ? JSON.stringify(extracted)
          : "";
    if (!text) {
      throw new ProviderRequestError(
        `${params.providerName} response did not match text JSONPath "${config.responseTextPath || "choices[0].message.content"}".`,
        { errorType: "other" }
      );
    }
    return { text };
  } finally {
    cleanup();
  }
}

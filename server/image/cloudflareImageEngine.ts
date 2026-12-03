import type {
  CloudflareAuthMode,
  ImageAspectRatio,
  ImageQualityTier,
} from "../../src/types/jarvis";
import {
  CLOUDFLARE_IMAGE_MODELS,
  findImageModelSpec,
  resolveDimensionsForQualityAndRatio,
} from "../../src/services/image/imageModelRegistry";
import { sanitizeServerMessage, ServerGeminiError } from "../gemini/geminiClient";
import { validateServerBase64ImageIntegrity } from "../gemini/imageEngine";

const CLOUDFLARE_API_ORIGIN = "https://api.cloudflare.com/client/v4";
const MAX_RESPONSE_BYTES = 15 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 60_000;

export type CloudflareFetchFn = typeof globalThis.fetch;

let customCloudflareFetch: CloudflareFetchFn | null = null;

export function setCloudflareFetchForTests(fn: CloudflareFetchFn | null): void {
  customCloudflareFetch = fn;
}

function getFetchImpl(): CloudflareFetchFn {
  return customCloudflareFetch || globalThis.fetch;
}

export function assertSafeHttpsEndpoint(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new ServerGeminiError("Custom Cloudflare Worker URL is empty.", {
      errorType: "unsupported",
      statusCode: 400,
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ServerGeminiError("Cloudflare Worker URL is malformed.", {
      errorType: "unsupported",
      statusCode: 400,
    });
  }
  if (parsed.protocol !== "https:") {
    throw new ServerGeminiError(
      "Cloudflare endpoints strictly require HTTPS.",
      { errorType: "unsupported", statusCode: 400 }
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".local") ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^fc00:/i.test(host) ||
    /^fe80:/i.test(host)
  ) {
    throw new ServerGeminiError(
      "Local or private-network URLs are blocked for Cloudflare proxy requests.",
      { errorType: "unsupported", statusCode: 400 }
    );
  }
  return parsed;
}

export function getCloudflareImageServerStatus(): {
  serverConfigured: boolean;
  accountConfigured: boolean;
  workerConfigured: boolean;
  freeTierNote: string;
} {
  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const apiToken = (process.env.CLOUDFLARE_API_TOKEN || "").trim();
  const workerBase = (process.env.CLOUDFLARE_WORKERS_AI_BASE_URL || "").trim();
  const accountConfigured = Boolean(accountId && apiToken);
  const workerConfigured = Boolean(workerBase);
  return {
    serverConfigured: accountConfigured || workerConfigured,
    accountConfigured,
    workerConfigured,
    freeTierNote:
      "Cloudflare Workers AI free tier grants 10,000 Neurons/day per account (resets 00:00 UTC).",
  };
}

export interface CloudflareExecutionConfig {
  endpointUrl: string;
  headers: Record<string, string>;
  authSource: "server_proxy" | "byok_keystore" | "custom_worker";
}

export function resolveCloudflareExecutionConfig(params: {
  modelId: string;
  authMode?: CloudflareAuthMode;
  byokAccountId?: string;
  byokApiToken?: string;
  customWorkerUrl?: string;
}): CloudflareExecutionConfig {
  const mode: CloudflareAuthMode = params.authMode || "server_proxy";
  const modelPath = encodeURIComponent(params.modelId)
    .replace(/%2F/gi, "/")
    .replace(/%40/gi, "@");

  if (mode === "custom_worker") {
    const workerUrl = params.customWorkerUrl?.trim() || "";
    const parsed = assertSafeHttpsEndpoint(workerUrl);
    const headers: Record<string, string> = {};
    const token = params.byokApiToken?.trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return {
      endpointUrl: parsed.toString(),
      headers,
      authSource: "custom_worker",
    };
  }

  if (mode === "byok_keystore") {
    const accountId = (params.byokAccountId || "").trim();
    const apiToken = (params.byokApiToken || "").trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(accountId) || !apiToken) {
      throw new ServerGeminiError(
        "Cloudflare BYOK mode requires both your Account ID and API Token saved in Keystore.",
        { errorType: "auth", statusCode: 401 }
      );
    }
    return {
      endpointUrl: `${CLOUDFLARE_API_ORIGIN}/accounts/${accountId}/ai/run/${modelPath}`,
      headers: {
        Authorization: `Bearer ${apiToken}`,
      },
      authSource: "byok_keystore",
    };
  }

  // Server-managed Cloudflare proxy mode
  const serverWorkerUrl = (process.env.CLOUDFLARE_WORKERS_AI_BASE_URL || "").trim();
  const serverAccountId = (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const serverToken = (process.env.CLOUDFLARE_API_TOKEN || "").trim();

  if (serverWorkerUrl) {
    const parsed = assertSafeHttpsEndpoint(serverWorkerUrl);
    const headers: Record<string, string> = {};
    if (serverToken) {
      headers.Authorization = `Bearer ${serverToken}`;
    }
    return {
      endpointUrl: parsed.toString(),
      headers,
      authSource: "server_proxy",
    };
  }

  if (!serverAccountId || !serverToken) {
    throw new ServerGeminiError(
      "Cloudflare Workers AI is not configured on the backend server yet (set CLOUDFLARE_ACCOUNT_ID & CLOUDFLARE_API_TOKEN in server environment, or configure BYOK / custom HTTPS Worker in Settings).",
      { errorType: "auth", statusCode: 401 }
    );
  }

  return {
    endpointUrl: `${CLOUDFLARE_API_ORIGIN}/accounts/${serverAccountId}/ai/run/${modelPath}`,
    headers: {
      Authorization: `Bearer ${serverToken}`,
    },
    authSource: "server_proxy",
  };
}

export function validateCloudflareModelId(rawModelId?: string): string {
  const candidate = (rawModelId || "").trim();
  if (!candidate) {
    return CLOUDFLARE_IMAGE_MODELS[0].id;
  }
  const spec = findImageModelSpec(candidate);
  if (spec && spec.providerId === "cloudflare") {
    return spec.id;
  }
  throw new ServerGeminiError(
    `Unsupported Cloudflare image model "${candidate}". Select a curated Workers AI image model.`,
    { errorType: "model", statusCode: 400 }
  );
}

export function buildCloudflareRequest(params: {
  modelId: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  quality: ImageQualityTier;
  referenceImage?: { mimeType: string; base64Data: string };
  seed?: number;
}): {
  body: string | FormData;
  contentTypeHeader?: string;
} {
  const { width, height, steps } = resolveDimensionsForQualityAndRatio(
    params.aspectRatio,
    params.quality,
    params.modelId
  );
  const cleanPrompt = params.prompt.trim().slice(0, 2000);

  // @cf/black-forest-labs/flux-2-dev uses multipart/form-data per Cloudflare REST API spec
  if (params.modelId === "@cf/black-forest-labs/flux-2-dev") {
    const form = new FormData();
    form.set("prompt", cleanPrompt);
    form.set("steps", String(steps));
    form.set("width", String(width));
    form.set("height", String(height));
    if (typeof params.seed === "number" && Number.isFinite(params.seed)) {
      form.set("seed", String(Math.floor(params.seed)));
    }
    if (params.referenceImage?.base64Data) {
      const rawBytes = Buffer.from(params.referenceImage.base64Data, "base64");
      const blob = new Blob([rawBytes], {
        type: params.referenceImage.mimeType || "image/png",
      });
      form.set("input_image_0", blob, "reference.png");
    }
    return { body: form };
  }

  // @cf/black-forest-labs/flux-1-schnell JSON payload
  if (params.modelId === "@cf/black-forest-labs/flux-1-schnell") {
    return {
      contentTypeHeader: "application/json",
      body: JSON.stringify({
        prompt: cleanPrompt,
        steps,
        ...(typeof params.seed === "number" && Number.isFinite(params.seed)
          ? { seed: Math.floor(params.seed) }
          : {}),
      }),
    };
  }

  // SDXL Base 1.0 / SDXL Lightning JSON payload
  const payload: Record<string, unknown> = {
    prompt: cleanPrompt,
    width,
    height,
    num_steps: steps,
  };
  if (
    params.modelId === "@cf/stabilityai/stable-diffusion-xl-base-1.0" &&
    params.referenceImage?.base64Data
  ) {
    const imgBuf = Buffer.from(params.referenceImage.base64Data, "base64");
    if (imgBuf.length <= 4 * 1024 * 1024) {
      payload.image = Array.from(imgBuf);
      payload.strength = 0.72;
    }
  }
  return {
    contentTypeHeader: "application/json",
    body: JSON.stringify(payload),
  };
}

function classifyCloudflareHttpError(
  status: number,
  bodyText: string
): ServerGeminiError {
  const sanitizedBody = sanitizeServerMessage(bodyText);
  const lower = sanitizedBody.toLowerCase();

  if (status === 401 || status === 403) {
    return new ServerGeminiError(
      `Cloudflare Workers AI authentication failed (HTTP ${status}). Verify your Account ID and API Token permissions (Workers AI: Read/Edit).`,
      { errorType: "auth", statusCode: status }
    );
  }

  if (status === 429) {
    const isNeuronDaily =
      lower.includes("neuron") ||
      lower.includes("daily") ||
      lower.includes("quota") ||
      lower.includes("free");
    return new ServerGeminiError(
      isNeuronDaily
        ? "Cloudflare Workers AI daily free-tier allowance (10,000 Neurons/day, resets 00:00 UTC) or rate limit reached (HTTP 429). Wait for reset or check your Cloudflare quota."
        : "Cloudflare Workers AI rate limit reached (HTTP 429). Please retry shortly.",
      { errorType: "quota", statusCode: 429 }
    );
  }

  if (status === 404) {
    return new ServerGeminiError(
      "Cloudflare Workers AI model endpoint returned HTTP 404 (model unavailable or invalid Account ID).",
      { errorType: "model", statusCode: 404 }
    );
  }

  if (status === 400) {
    const isSafety =
      lower.includes("nsfw") ||
      lower.includes("safety") ||
      lower.includes("flagged") ||
      lower.includes("policy");
    return new ServerGeminiError(
      isSafety
        ? "Image request was blocked by Cloudflare content safety filters."
        : `Cloudflare Workers AI rejected the request parameters: ${sanitizedBody || "HTTP 400"}`,
      { errorType: "unsupported", statusCode: 400 }
    );
  }

  return new ServerGeminiError(
    `Cloudflare Workers AI failed (HTTP ${status}): ${sanitizedBody || "Unexpected error"}`,
    { errorType: status >= 500 ? "network" : "other", statusCode: status || 502 }
  );
}

export async function parseCloudflareImageResponse(
  resp: Response
): Promise<{ base64Data: string; mimeType: string }> {
  const contentLength = Number(resp.headers.get("content-length") || 0);
  if (contentLength > MAX_RESPONSE_BYTES) {
    throw new ServerGeminiError(
      "Cloudflare image response exceeds 15 MB safety limit.",
      { errorType: "other", statusCode: 502 }
    );
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    let extractedMsg = errText;
    try {
      const parsedErr = JSON.parse(errText) as {
        errors?: Array<{ message?: string }>;
        error?: string;
      };
      if (Array.isArray(parsedErr.errors) && parsedErr.errors[0]?.message) {
        extractedMsg = parsedErr.errors.map((e) => e.message).join("; ");
      } else if (parsedErr.error) {
        extractedMsg = parsedErr.error;
      }
    } catch {
      // keep raw text
    }
    throw classifyCloudflareHttpError(resp.status, extractedMsg);
  }

  const contentType = (resp.headers.get("content-type") || "").toLowerCase();

  // SDXL models return binary image/png (or image/jpeg / image/webp)
  if (contentType.startsWith("image/")) {
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length > MAX_RESPONSE_BYTES) {
      throw new ServerGeminiError(
        "Generated Cloudflare image exceeded 15 MB size limit.",
        { errorType: "other", statusCode: 502 }
      );
    }
    const base64Raw = buf.toString("base64");
    const integrity = validateServerBase64ImageIntegrity(base64Raw, contentType);
    if (!integrity.valid) {
      throw new ServerGeminiError(
        `Cloudflare returned invalid binary image bytes: ${integrity.reason}`,
        { errorType: "other", statusCode: 502 }
      );
    }
    return {
      base64Data: integrity.base64Data,
      mimeType: integrity.mimeType,
    };
  }

  // FLUX models & custom workers return JSON { result: { image: "<base64>" } } or { image: "<base64>" }
  const json = (await resp.json()) as {
    success?: boolean;
    errors?: Array<{ message?: string }>;
    result?: { image?: string } | string;
    image?: string;
    mimeType?: string;
  };

  if (json.success === false && Array.isArray(json.errors) && json.errors.length > 0) {
    throw classifyCloudflareHttpError(
      400,
      json.errors.map((e) => e.message || "").join("; ")
    );
  }

  let rawImage =
    typeof json.result === "object" && json.result !== null
      ? json.result.image
      : typeof json.result === "string"
        ? json.result
        : json.image;

  if (!rawImage || typeof rawImage !== "string") {
    throw new ServerGeminiError(
      "Cloudflare Workers AI completed without returning image bytes.",
      { errorType: "other", statusCode: 502 }
    );
  }

  let claimedMime = json.mimeType || "image/png";
  const dataUrlMatch = rawImage.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (dataUrlMatch) {
    claimedMime = dataUrlMatch[1];
    rawImage = dataUrlMatch[2];
  }

  const integrity = validateServerBase64ImageIntegrity(rawImage, claimedMime);
  if (!integrity.valid) {
    throw new ServerGeminiError(
      `Cloudflare returned corrupted base64 image data: ${integrity.reason}`,
      { errorType: "other", statusCode: 502 }
    );
  }

  return {
    base64Data: integrity.base64Data,
    mimeType: integrity.mimeType,
  };
}

export async function testCloudflareImageConnection(params: {
  authMode?: CloudflareAuthMode;
  byokAccountId?: string;
  byokApiToken?: string;
  customWorkerUrl?: string;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
}> {
  const start = Date.now();
  const mode = params.authMode || "server_proxy";
  try {
    if (mode === "custom_worker") {
      const parsed = assertSafeHttpsEndpoint(params.customWorkerUrl || "");
      const headers: Record<string, string> = {};
      if (params.byokApiToken?.trim()) {
        headers.Authorization = `Bearer ${params.byokApiToken.trim()}`;
      }
      const resp = await getFetchImpl()(parsed.toString(), {
        method: "OPTIONS",
        headers,
        signal: params.signal,
      }).catch(async () => {
        return await getFetchImpl()(parsed.toString(), {
          method: "GET",
          headers,
          signal: params.signal,
        });
      });
      return {
        ok: resp.status < 500,
        latencyMs: Date.now() - start,
        message:
          resp.status < 500
            ? `Custom HTTPS Worker endpoint reachable (${parsed.host}).`
            : `Custom Worker returned HTTP ${resp.status}.`,
      };
    }

    const accountId =
      mode === "byok_keystore"
        ? (params.byokAccountId || "").trim()
        : (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
    const apiToken =
      mode === "byok_keystore"
        ? (params.byokApiToken || "").trim()
        : (process.env.CLOUDFLARE_API_TOKEN || "").trim();

    if (!accountId || !apiToken) {
      return {
        ok: false,
        latencyMs: 0,
        message:
          mode === "byok_keystore"
            ? "Enter both your Cloudflare Account ID and API Token first."
            : "Server CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN secrets are not set.",
      };
    }

    const verifyUrl = `${CLOUDFLARE_API_ORIGIN}/accounts/${encodeURIComponent(
      accountId
    )}/ai/models/search?per_page=5&task=Text-to-Image`;
    const resp = await getFetchImpl()(verifyUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiToken}`,
      },
      signal: params.signal,
    });

    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      const err = classifyCloudflareHttpError(resp.status, txt);
      return {
        ok: false,
        latencyMs: Date.now() - start,
        message: err.message,
      };
    }

    return {
      ok: true,
      latencyMs: Date.now() - start,
      message: "Cloudflare Workers AI Text-to-Image models verified and ready.",
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message:
        err instanceof Error
          ? sanitizeServerMessage(err.message)
          : "Unable to verify Cloudflare Workers AI connection.",
    };
  }
}

export async function executeCloudflareImageGeneration(params: {
  prompt: string;
  modelId?: string;
  quality?: ImageQualityTier;
  aspectRatio?: ImageAspectRatio;
  mode?: "generate" | "edit" | "variation";
  referenceImage?: { mimeType: string; base64Data: string };
  authMode?: CloudflareAuthMode;
  byokAccountId?: string;
  byokApiToken?: string;
  customWorkerUrl?: string;
  signal?: AbortSignal;
}): Promise<{
  dataUrl: string;
  mimeType: string;
  caption: string;
  modelId: string;
  mode: "generate" | "edit" | "variation";
  aspectRatio: ImageAspectRatio;
  providerId: "cloudflare";
}> {
  const modelId = validateCloudflareModelId(params.modelId);
  const spec = findImageModelSpec(modelId);
  const quality: ImageQualityTier = params.quality || "balanced";
  const aspectRatio: ImageAspectRatio = params.aspectRatio || "1:1";
  const mode: "generate" | "edit" | "variation" =
    params.mode || (params.referenceImage ? "edit" : "generate");

  if (params.referenceImage && spec && !spec.capabilities.imageToImage) {
    throw new ServerGeminiError(
      `${spec.displayName} only supports text-to-image generation. Switch to FLUX.2 Dev or SDXL 1.0 Base for reference image edits.`,
      { errorType: "unsupported", statusCode: 400 }
    );
  }

  const execConfig = resolveCloudflareExecutionConfig({
    modelId,
    authMode: params.authMode,
    byokAccountId: params.byokAccountId,
    byokApiToken: params.byokApiToken,
    customWorkerUrl: params.customWorkerUrl,
  });

  const built = buildCloudflareRequest({
    modelId,
    prompt: params.prompt,
    aspectRatio,
    quality,
    referenceImage: params.referenceImage,
  });

  const timeoutController = new AbortController();
  const timer = globalThis.setTimeout(
    () => timeoutController.abort(),
    REQUEST_TIMEOUT_MS
  );
  const onParentAbort = () => timeoutController.abort();
  params.signal?.addEventListener("abort", onParentAbort, { once: true });

  try {
    const headers: Record<string, string> = {
      ...execConfig.headers,
      ...(built.contentTypeHeader
        ? { "Content-Type": built.contentTypeHeader }
        : {}),
    };

    const resp = await getFetchImpl()(execConfig.endpointUrl, {
      method: "POST",
      headers,
      body: built.body,
      signal: timeoutController.signal,
    });

    const parsed = await parseCloudflareImageResponse(resp);
    return {
      dataUrl: `data:${parsed.mimeType};base64,${parsed.base64Data}`,
      mimeType: parsed.mimeType,
      caption: `Generated with Cloudflare Workers AI (${spec?.displayName || modelId}).`,
      modelId,
      mode,
      aspectRatio,
      providerId: "cloudflare",
    };
  } catch (err) {
    if (params.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new ServerGeminiError(
        "Cloudflare Workers AI image request timed out after 60 seconds.",
        { errorType: "network", statusCode: 504 }
      );
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
    params.signal?.removeEventListener("abort", onParentAbort);
  }
}

import { apiFetch } from "../apiClient";
import { extractDocumentedRateLimitHeaders } from "../quotaManager";
import { ProviderRequestError } from "./types";
import { combineAbortSignals, extractCleanErrorMessage } from "./systemPromptBuilder";

export function withTimeoutSignal(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const timeoutCtrl = new AbortController();
  const timer = globalThis.setTimeout(() => timeoutCtrl.abort(), timeoutMs);
  return {
    signal: combineAbortSignals(externalSignal, timeoutCtrl.signal),
    cleanup: () => globalThis.clearTimeout(timer),
  };
}

export function extractJsonPathValue(root: unknown, rawPath?: string): unknown {
  const path = (rawPath || "").trim();
  if (!path) return root;
  const normalized = path
    .replace(/^\$\.?/, "")
    .replace(/\[(\d+)\]/g, ".$1");
  const segments = normalized.split(".").filter(Boolean);
  let cursor: unknown = root;
  for (const seg of segments) {
    if (cursor === null || cursor === undefined) return undefined;
    if (Array.isArray(cursor)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) {
        return undefined;
      }
      cursor = cursor[idx];
    } else if (typeof cursor === "object") {
      cursor = (cursor as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return cursor;
}

export interface ParsedSseEvent {
  event: string;
  data: string;
}

export async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal | undefined,
  onEvent: (evt: ParsedSseEvent) => void
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let currentEvent = "message";

  const dispatchBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let eventName = currentEvent;
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim() || "message";
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length > 0) {
      onEvent({ event: eventName, data: dataLines.join("\n").trim() });
    }
    currentEvent = "message";
  };

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw new DOMException("Aborted", "AbortError");
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sepIdx = buffer.search(/\r?\n\r?\n/);
      while (sepIdx !== -1) {
        const rawBlock = buffer.slice(0, sepIdx);
        const matchLen = buffer.slice(sepIdx).startsWith("\r\n\r\n") ? 4 : 2;
        buffer = buffer.slice(sepIdx + matchLen);
        if (rawBlock.trim()) {
          dispatchBlock(rawBlock);
        }
        sepIdx = buffer.search(/\r?\n\r?\n/);
      }
    }

    const trailing = decoder.decode();
    if (trailing) buffer += trailing;
    if (buffer.trim()) {
      dispatchBlock(buffer);
    }
  } finally {
    reader.releaseLock();
  }
}

export function buildProviderError(
  status: number,
  rawPayload: unknown,
  fallbackMessage: string,
  providerLabel: string,
  headers?: Headers | Record<string, string> | null
): ProviderRequestError {
  let apiMessage = "";
  if (typeof rawPayload === "string") {
    apiMessage = rawPayload;
  } else if (rawPayload && typeof rawPayload === "object") {
    const obj = rawPayload as Record<string, unknown>;
    const nestedErr = obj.error as Record<string, unknown> | string | undefined;
    if (typeof nestedErr === "string") {
      apiMessage = nestedErr;
    } else if (nestedErr && typeof nestedErr === "object") {
      apiMessage =
        String(nestedErr.message || nestedErr.error || "") ||
        JSON.stringify(obj);
    } else if (typeof obj.message === "string") {
      apiMessage = obj.message;
    } else if (typeof obj.detail === "string") {
      apiMessage = obj.detail;
    }
  }

  const rateLimitHeaders = extractDocumentedRateLimitHeaders(headers);
  const retryAfterHeader =
    headers instanceof Headers
      ? headers.get("retry-after")
      : headers?.["retry-after"] ?? null;

  if (status === 402) {
    return new ProviderRequestError(
      apiMessage
        ? `${providerLabel}: Billing or credits required (HTTP 402). ${apiMessage}`
        : `${providerLabel}: Billing or inference credits required (HTTP 402).`,
      {
        errorType: "quota",
        statusCode: 402,
        retryAfterHeader,
        rateLimitHeaders,
      }
    );
  }

  const clean = extractCleanErrorMessage(
    JSON.stringify({
      error: {
        code: status,
        message: apiMessage || `${providerLabel} returned HTTP ${status}`,
      },
    }),
    fallbackMessage,
    providerLabel
  );

  const errorType =
    clean.isAuthError || clean.isPermissionError
      ? "auth"
      : clean.isRateLimitError
        ? "quota"
        : clean.isModelUnavailable
          ? "model"
          : clean.isNetworkError
            ? "network"
            : status === 400
              ? "unsupported"
              : "other";

  return new ProviderRequestError(clean.message, {
    errorType,
    statusCode: status || clean.statusCode,
    retryAfterHeader,
    rateLimitHeaders,
  });
}

let customUniversalFetchForTests: typeof fetch | null = null;

export function setUniversalFetchForTests(fetcher: typeof fetch | null): void {
  customUniversalFetchForTests = fetcher;
}

export async function smartProviderFetch(params: {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  stream?: boolean;
  responseMode?: "json" | "text" | "binary_base64" | "stream";
  useProxy?: boolean;
  serverAuthKind?: "cloudflare_env";
  cloudflareModelId?: string;
  signal?: AbortSignal;
}): Promise<Response> {
  const method = params.method || "POST";
  const executeViaProxy = () =>
    apiFetch("/api/providers/proxy", {
      method: "POST",
      signal: params.signal,
      body: JSON.stringify({
        url: params.url,
        method,
        headers: params.headers,
        body: params.body,
        stream: Boolean(params.stream),
        responseMode: params.responseMode,
        serverAuthKind: params.serverAuthKind,
        cloudflareModelId: params.cloudflareModelId,
      }),
    });

  if (params.useProxy || params.serverAuthKind) {
    return executeViaProxy();
  }

  try {
    const serialized =
      method === "GET" || params.body === undefined || params.body === null
        ? undefined
        : typeof params.body === "string" || params.body instanceof FormData
          ? (params.body as BodyInit)
          : JSON.stringify(params.body);

    const headers = { ...(params.headers || {}) };
    if (
      serialized &&
      typeof serialized === "string" &&
      !headers["Content-Type"] &&
      !headers["content-type"]
    ) {
      headers["Content-Type"] = "application/json";
    }

    const fetcher = customUniversalFetchForTests || fetch;
    return await fetcher(params.url, {
      method,
      headers,
      body: serialized,
      signal: params.signal,
    });
  } catch (directErr) {
    if (params.signal?.aborted) {
      throw directErr;
    }
    const msg =
      directErr instanceof Error ? directErr.message.toLowerCase() : "";
    const looksLikeCorsOrBrowserNetwork =
      !(params.body instanceof FormData) &&
      (msg.includes("failed to fetch") ||
        msg.includes("cors") ||
        msg.includes("load failed") ||
        msg.includes("networkerror"));

    if (looksLikeCorsOrBrowserNetwork) {
      return executeViaProxy();
    }
    throw directErr;
  }
}

export async function readProxyOrDirectBinaryDataUrl(
  res: Response
): Promise<{ dataUrl: string; mimeType: string; base64Data: string }> {
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("application/json")) {
    const data = (await res.json()) as {
      dataUrl?: string;
      mimeType?: string;
      base64Data?: string;
      data?: Array<{ b64_json?: string; url?: string }>;
    };
    if (data.dataUrl && data.base64Data) {
      return {
        dataUrl: data.dataUrl,
        mimeType: data.mimeType || "image/png",
        base64Data: data.base64Data,
      };
    }
    if (data.dataUrl) {
      const m = data.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (m) {
        return { dataUrl: data.dataUrl, mimeType: m[1], base64Data: m[2] };
      }
    }
    const firstB64 = data.data?.[0]?.b64_json;
    if (firstB64) {
      return {
        dataUrl: `data:image/png;base64,${firstB64}`,
        mimeType: "image/png",
        base64Data: firstB64,
      };
    }
    throw new Error("Upstream JSON response did not contain binary image data.");
  }

  const arr = new Uint8Array(await res.arrayBuffer());
  const base64Data = uint8ArrayToBase64(arr);
  const cleanMime = contentType.split(";")[0] || "image/png";
  return {
    dataUrl: `data:${cleanMime};base64,${base64Data}`,
    mimeType: cleanMime,
    base64Data,
  };
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

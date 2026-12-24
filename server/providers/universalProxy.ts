import { Router, type Response } from "express";
import {
  isAdminFirebaseCaller,
  requireAuthorizedFirebaseUser,
  type AuthenticatedRequest,
} from "../auth/firebaseAdminAuth";
import { CentralConfigStore, sharedCentralConfigStore } from "../config/configStore";
import { ServerGeminiError, sanitizeServerMessage } from "../gemini/geminiClient";
import { validateServerBase64ImageIntegrity } from "../gemini/imageEngine";
import { ServerQuotaService, sharedQuotaService } from "../quota/quotaService";
import {
  logStructured,
  resolveRequestId,
  sharedProviderCircuitBreaker,
  type TracedRequest,
} from "../reliability/providerReliability";

const MAX_PROXY_RESPONSE_BYTES = 16 * 1024 * 1024;
const DEFAULT_PROXY_TIMEOUT_MS = 65_000;

export type UniversalProxyFetchFn = typeof globalThis.fetch;

let customProxyFetch: UniversalProxyFetchFn | null = null;

export function setUniversalProxyFetchForTests(
  fn: UniversalProxyFetchFn | null
): void {
  customProxyFetch = fn;
}

function getProxyFetch(): UniversalProxyFetchFn {
  return customProxyFetch || globalThis.fetch;
}

const DISALLOWED_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^::1$/,
  /^\[::1\]$/,
  /^0:0:0:0:0:0:0:1$/,
  /\.local$/i,
  /\.internal$/i,
  /\.localhost$/i,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
  /^fc00:/i,
  /^fd[0-9a-f]{2}:/i,
  /^fe80:/i,
  /^::ffff:127\./i,
  /^::ffff:10\./i,
  /^::ffff:192\.168\./i,
  /^::ffff:169\.254\./i,
];

export function assertSafeProxyTargetUrl(rawUrl: string): URL {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) {
    throw new ServerGeminiError("Target provider URL is required.", {
      errorType: "unsupported",
      statusCode: 400,
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ServerGeminiError("Provider URL is malformed.", {
      errorType: "unsupported",
      statusCode: 400,
    });
  }

  if (parsed.protocol !== "https:") {
    throw new ServerGeminiError(
      "External AI provider endpoints strictly require HTTPS.",
      { errorType: "unsupported", statusCode: 400 }
    );
  }

  if (parsed.username || parsed.password) {
    throw new ServerGeminiError(
      "Embedded URL credentials are not permitted.",
      { errorType: "unsupported", statusCode: 400 }
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || DISALLOWED_HOST_PATTERNS.some((re) => re.test(host))) {
    throw new ServerGeminiError(
      "Local, loopback, metadata, or private-network URLs are blocked.",
      { errorType: "unsupported", statusCode: 400 }
    );
  }

  return parsed;
}

const SAFE_OUTBOUND_HEADERS_BLOCKLIST = new Set([
  "host",
  "connection",
  "content-length",
  "cookie",
  "set-cookie",
  "transfer-encoding",
  "upgrade",
]);

function filterOutboundHeaders(
  rawHeaders: unknown
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeaders || typeof rawHeaders !== "object" || Array.isArray(rawHeaders)) {
    return out;
  }
  for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
    if (typeof v !== "string") continue;
    const cleanKey = k.trim();
    if (!cleanKey || cleanKey.length > 80) continue;
    if (SAFE_OUTBOUND_HEADERS_BLOCKLIST.has(cleanKey.toLowerCase())) continue;
    if (/[\r\n]/.test(cleanKey) || /[\r\n]/.test(v)) continue;
    out[cleanKey] = v;
  }
  return out;
}

function collectSafeRateLimitHeaders(
  headers: Headers
): Record<string, string> | undefined {
  const keys = [
    "retry-after",
    "x-ratelimit-limit-requests",
    "x-ratelimit-remaining-requests",
    "x-ratelimit-reset-requests",
    "x-ratelimit-limit-tokens",
    "x-ratelimit-remaining-tokens",
    "x-ratelimit-reset-tokens",
    "anthropic-ratelimit-requests-remaining",
    "anthropic-ratelimit-tokens-remaining",
  ];
  const collected: Record<string, string> = {};
  for (const k of keys) {
    const val = headers.get(k);
    if (val) collected[k] = val;
  }
  return Object.keys(collected).length > 0 ? collected : undefined;
}

export async function executeSafeUniversalProxy(params: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  stream?: boolean;
  responseMode?: "json" | "text" | "binary_base64" | "stream";
  serverAuthKind?: "cloudflare_env";
  cloudflareModelId?: string;
  signal?: AbortSignal;
}): Promise<{
  status: number;
  ok: boolean;
  contentType: string;
  rateLimitHeaders?: Record<string, string>;
  data?: unknown;
  text?: string;
  base64Data?: string;
  dataUrl?: string;
  upstreamResponse?: globalThis.Response;
}> {
  let targetUrl = params.url;
  const outboundHeaders = filterOutboundHeaders(params.headers);

  if (params.serverAuthKind === "cloudflare_env") {
    const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
    const apiToken = (process.env.CLOUDFLARE_API_TOKEN || "").trim();
    if (!accountId || !apiToken) {
      throw new ServerGeminiError(
        "Server Cloudflare Workers AI credentials are not configured.",
        { errorType: "auth", statusCode: 401 }
      );
    }
    const model = (params.cloudflareModelId || "@cf/meta/llama-3.3-70b-instruct-fp8-fast")
      .trim()
      .replace(/^\/+/, "");
    targetUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
      accountId
    )}/ai/run/${model}`;
    outboundHeaders.Authorization = `Bearer ${apiToken}`;
  }

  const parsed = assertSafeProxyTargetUrl(targetUrl);
  const method =
    (params.method || "POST").toUpperCase() === "GET" ? "GET" : "POST";

  let serializedBody: string | undefined;
  if (method !== "GET" && params.body !== undefined && params.body !== null) {
    if (typeof params.body === "string") {
      serializedBody = params.body;
    } else {
      serializedBody = JSON.stringify(params.body);
      if (!outboundHeaders["Content-Type"] && !outboundHeaders["content-type"]) {
        outboundHeaders["Content-Type"] = "application/json";
      }
    }
  }

  const timeoutController = new AbortController();
  const timer = globalThis.setTimeout(
    () => timeoutController.abort(),
    DEFAULT_PROXY_TIMEOUT_MS
  );
  const onParentAbort = () => timeoutController.abort();
  params.signal?.addEventListener("abort", onParentAbort, { once: true });

  try {
    const resp = await getProxyFetch()(parsed.toString(), {
      method,
      headers: outboundHeaders,
      body: serializedBody,
      signal: timeoutController.signal,
    });

    const contentType = (resp.headers.get("content-type") || "").toLowerCase();
    const rateLimitHeaders = collectSafeRateLimitHeaders(resp.headers);

    if (
      (params.stream || params.responseMode === "stream") &&
      resp.ok &&
      contentType.includes("text/event-stream")
    ) {
      return {
        status: resp.status,
        ok: true,
        contentType,
        rateLimitHeaders,
        upstreamResponse: resp,
      };
    }

    const contentLength = Number(resp.headers.get("content-length") || 0);
    if (contentLength > MAX_PROXY_RESPONSE_BYTES) {
      throw new ServerGeminiError(
        "Upstream provider response exceeded 16 MB safety limit.",
        { errorType: "other", statusCode: 502 }
      );
    }

    if (
      (params.responseMode === "binary_base64" ||
        contentType.startsWith("image/") ||
        contentType.startsWith("audio/")) &&
      resp.ok
    ) {
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length > MAX_PROXY_RESPONSE_BYTES) {
        throw new ServerGeminiError(
          "Upstream binary asset exceeded 16 MB safety limit.",
          { errorType: "other", statusCode: 502 }
        );
      }
      const base64Raw = buf.toString("base64");
      if (contentType.startsWith("image/")) {
        const integrity = validateServerBase64ImageIntegrity(
          base64Raw,
          contentType
        );
        if (!integrity.valid) {
          throw new ServerGeminiError(
            `Upstream provider returned invalid image bytes: ${integrity.reason}`,
            { errorType: "other", statusCode: 502 }
          );
        }
        return {
          status: resp.status,
          ok: true,
          contentType: integrity.mimeType,
          rateLimitHeaders,
          base64Data: integrity.base64Data,
          dataUrl: `data:${integrity.mimeType};base64,${integrity.base64Data}`,
        };
      }
      const cleanMime = contentType.split(";")[0] || "application/octet-stream";
      return {
        status: resp.status,
        ok: true,
        contentType: cleanMime,
        rateLimitHeaders,
        base64Data: base64Raw,
        dataUrl: `data:${cleanMime};base64,${base64Raw}`,
      };
    }

    const rawText = await resp.text();
    if (contentType.includes("application/json")) {
      try {
        const parsedJson = JSON.parse(rawText);
        return {
          status: resp.status,
          ok: resp.ok,
          contentType,
          rateLimitHeaders,
          data: parsedJson,
        };
      } catch {
        return {
          status: resp.status,
          ok: resp.ok,
          contentType,
          rateLimitHeaders,
          text: sanitizeServerMessage(rawText),
        };
      }
    }

    try {
      const parsedFallback = JSON.parse(rawText);
      return {
        status: resp.status,
        ok: resp.ok,
        contentType: contentType || "application/json",
        rateLimitHeaders,
        data: parsedFallback,
      };
    } catch {
      return {
        status: resp.status,
        ok: resp.ok,
        contentType: contentType || "text/plain",
        rateLimitHeaders,
        text: rawText.slice(0, 120_000),
      };
    }
  } finally {
    globalThis.clearTimeout(timer);
    params.signal?.removeEventListener("abort", onParentAbort);
  }
}

function sendProxyError(res: Response, err: unknown): void {
  if (err instanceof DOMException && err.name === "AbortError") {
    if (!res.headersSent) {
      res.status(408).json({
        error: "Provider request timed out or was cancelled.",
        errorType: "network",
        statusCode: 408,
      });
    }
    return;
  }
  if (err instanceof ServerGeminiError) {
    if (!res.headersSent) {
      res.status(err.statusCode || 500).json({
        error: sanitizeServerMessage(err.message),
        errorType: err.errorType,
        statusCode: err.statusCode,
      });
    }
    return;
  }
  const msg = sanitizeServerMessage(
    err instanceof Error ? err.message : "Universal provider proxy request failed."
  );
  if (!res.headersSent) {
    res.status(502).json({
      error: msg,
      errorType: "network",
      statusCode: 502,
    });
  }
}

const CANONICAL_PROVIDER_HOSTS: Record<string, string> = {
  "api.groq.com": "groq",
  "generativelanguage.googleapis.com": "gemini",
  "openrouter.ai": "openrouter",
  "api.cloudflare.com": "cloudflare",
};

export function deriveCanonicalProviderKey(params: {
  serverAuthKind?: string;
  url?: string;
  providerId?: string;
}): string {
  if (params.serverAuthKind === "cloudflare_env") {
    return "cloudflare";
  }
  if (typeof params.url === "string" && params.url.trim()) {
    try {
      const hostname = new URL(params.url.trim()).hostname.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(CANONICAL_PROVIDER_HOSTS, hostname)) {
        return CANONICAL_PROVIDER_HOSTS[hostname];
      }
      if (hostname) {
        return hostname.slice(0, 64);
      }
    } catch {
      // fall through to caller hint only if URL unparseable
    }
  }
  if (typeof params.providerId === "string" && params.providerId.trim()) {
    return params.providerId.trim().toLowerCase().slice(0, 40);
  }
  return "";
}

export interface UniversalProviderRouterOptions {
  configStore?: CentralConfigStore;
  quotaService?: ServerQuotaService;
}

export function createUniversalProviderRouter(
  options?: UniversalProviderRouterOptions
): Router {
  const configStore = options?.configStore || sharedCentralConfigStore;
  const quotaService = options?.quotaService || sharedQuotaService;
  const router = Router();
  router.use(requireAuthorizedFirebaseUser);

  router.post("/proxy", async (req: AuthenticatedRequest & TracedRequest, res: Response) => {
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    res.setHeader("X-Request-Id", requestId);

    const abortCtrl = new AbortController();
    req.on("close", () => {
      if (!req.readableEnded && !req.complete) {
        abortCtrl.abort();
      }
    });

    let reservationId: string | null = null;
    const uid = req.authUser?.uid || "";
    const tier = isAdminFirebaseCaller(req.authUser) ? "admin" : "user";
    let providerKey = "";

    try {
      const maintenance = configStore.getConfig().maintenance;
      if (maintenance.enabled && tier !== "admin") {
        res.status(503).json({
          error: maintenance.message,
          errorType: "other",
          maintenance: true,
          requestId,
        });
        return;
      }

      const body = (req.body || {}) as {
        url?: string;
        method?: string;
        headers?: Record<string, string>;
        body?: unknown;
        stream?: boolean;
        responseMode?: "json" | "text" | "binary_base64" | "stream";
        serverAuthKind?: "cloudflare_env";
        cloudflareModelId?: string;
        providerId?: string;
        modelId?: string;
      };

      // Derive canonical provider key from target host/serverAuthKind to prevent spoofing.
      providerKey = deriveCanonicalProviderKey({
        serverAuthKind: body.serverAuthKind,
        url: body.url,
        providerId: body.providerId,
      });

      const nestedModel =
        body.body &&
        typeof body.body === "object" &&
        !Array.isArray(body.body) &&
        typeof (body.body as Record<string, unknown>).model === "string"
          ? ((body.body as Record<string, unknown>).model as string).trim()
          : "";

      const modelId =
        typeof body.modelId === "string" && body.modelId.trim()
          ? body.modelId.trim().slice(0, 128)
          : typeof body.cloudflareModelId === "string" && body.cloudflareModelId.trim()
            ? body.cloudflareModelId.trim().slice(0, 128)
            : nestedModel.slice(0, 128);

      if (providerKey && modelId) {
        const availability = configStore.isModelAvailable(
          modelId,
          providerKey,
          tier
        );
        if (!availability.allowed) {
          res.status(403).json({
            error: availability.reason || "Requested model is currently unavailable.",
            errorType: "model",
            replacementModelId: availability.replacementModelId,
            requestId,
          });
          return;
        }
      }

      if (providerKey && !sharedProviderCircuitBreaker.canExecute(providerKey)) {
        res.status(503).json({
          error: `Provider "${providerKey}" is temporarily cooling down after repeated errors. Please try a fallback provider.`,
          errorType: "network",
          requestId,
        });
        return;
      }

      // Always reserve server-side quota atomically for authenticated tracked requests.
      if (uid && providerKey) {
        const reserve = await quotaService.reserveQuota({
          uid,
          tier,
          providerId: providerKey,
          modelId: modelId || "default",
          requestId,
        });
        if (!reserve.ok) {
          res.status(reserve.statusCode).json(reserve.payload);
          return;
        }
        reservationId = reserve.reservation.reservationId;
      }

      const startedAt = Date.now();
      const result = await executeSafeUniversalProxy({
        url: body.url || "",
        method: body.method,
        headers: body.headers,
        body: body.body,
        stream: Boolean(body.stream),
        responseMode: body.responseMode,
        serverAuthKind: body.serverAuthKind,
        cloudflareModelId: body.cloudflareModelId,
        signal: abortCtrl.signal,
      });
      const latencyMs = Date.now() - startedAt;

      if (providerKey) {
        if (result.ok) {
          sharedProviderCircuitBreaker.recordSuccess(providerKey, latencyMs);
        } else if (result.status >= 500 || result.status === 429) {
          sharedProviderCircuitBreaker.recordFailure(providerKey);
        }
      }

      if (result.rateLimitHeaders) {
        for (const [k, v] of Object.entries(result.rateLimitHeaders)) {
          res.setHeader(k, v);
        }
      }

      if (result.upstreamResponse?.body) {
        res.status(result.status);
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("X-Accel-Buffering", "no");

        const reader = result.upstreamResponse.body.getReader();
        let receivedBytes = 0;
        let streamErrorCode: string | null = null;
        try {
          while (true) {
            if (abortCtrl.signal.aborted) {
              await reader.cancel().catch(() => {});
              streamErrorCode = "client_aborted";
              break;
            }
            const { value, done } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              receivedBytes += value.byteLength;
              res.write(Buffer.from(value));
            }
          }
        } catch (streamErr) {
          streamErrorCode = streamErr instanceof Error ? streamErr.name : "stream_error";
        } finally {
          if (reservationId && uid) {
            if (result.ok && receivedBytes > 0) {
              await quotaService.commitQuota({
                uid,
                reservationId,
              });
            } else {
              await quotaService.releaseQuota({
                uid,
                reservationId,
                errorCode: streamErrorCode || (result.ok ? "empty_stream" : `http_${result.status}`),
              });
            }
            reservationId = null;
          }
          res.end();
        }
        return;
      }

      if (reservationId && uid) {
        if (result.ok) {
          const usage = (result.data as { usage?: { prompt_tokens?: number; completion_tokens?: number } } | undefined)?.usage;
          await quotaService.commitQuota({
            uid,
            reservationId,
            promptTokens: usage?.prompt_tokens ?? 0,
            completionTokens: usage?.completion_tokens ?? 0,
          });
        } else {
          await quotaService.releaseQuota({
            uid,
            reservationId,
            errorCode: `http_${result.status}`,
          });
        }
        reservationId = null;
      }

      if (result.base64Data && result.dataUrl) {
        res.status(result.status).json({
          ok: result.ok,
          mimeType: result.contentType,
          base64Data: result.base64Data,
          dataUrl: result.dataUrl,
        });
        return;
      }

      if (result.data !== undefined) {
        res.status(result.status).json(result.data);
        return;
      }

      res
        .status(result.status)
        .type(result.contentType || "text/plain")
        .send(result.text || "");
    } catch (err) {
      if (providerKey) {
        sharedProviderCircuitBreaker.recordFailure(providerKey);
      }
      if (reservationId && uid) {
        await quotaService.releaseQuota({
          uid,
          reservationId,
          errorCode: err instanceof Error ? err.name : "proxy_error",
        });
        reservationId = null;
      }
      logStructured("warn", "universal_proxy_error", {
        requestId,
        providerId: providerKey || "unknown",
        error: err instanceof Error ? err.message : "proxy_error",
      });
      sendProxyError(res, err);
    }
  });

  return router;
}

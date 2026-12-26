import {
  applyCorsHeaders,
  handleCorsPreflight,
  resolveCorsOrigin,
} from "./cors";
import {
  FirebaseAuthError,
  verifyFirebaseIdToken,
  type VerifiedFirebaseToken,
} from "./firebaseJwt";
import {
  buildPublicPlatformConfigPayload,
  injectIdentityIntoMessages,
  isAdminCaller,
  resolveWorkerPlatformConfig,
  type ManagedQuotaTierConfig,
  type WorkerPlatformConfigEnv,
} from "./platformConfig";
import {
  generateWorkerRequestId,
  reserveWorkerQuotaDistributed,
} from "./quotaTracker";
import {
  QuotaLedgerDurableObject,
  type DurableObjectNamespaceLike,
} from "./quotaLedgerDo";
import { checkSlidingWindowRateLimit } from "./rateLimit";
import {
  copySafeRateLimitHeaders,
  mapUpstreamErrorStatus,
  sanitizeErrorText,
  safeUpstreamErrorMessage,
} from "./sanitize";
import {
  handleWorkerSearch,
  type WorkerSearchEnv,
  type WorkerSearchProviderId,
} from "./search";

export { QuotaLedgerDurableObject };

export type WorkerUpstreamProviderId =
  | "groq"
  | "kilo"
  | "gemini"
  | "openai"
  | "deepseek"
  | "xai"
  | "openrouter";

export interface WorkerEnv extends WorkerPlatformConfigEnv, WorkerSearchEnv {
  /** Optional Groq API key (Cloudflare Worker Secret). */
  GROQ_API_KEY?: string;
  /** Optional Kilo Gateway Personal Access Token (Cloudflare Worker Secret). */
  KILO_API_KEY?: string;
  /** Optional Google Gemini API key (Cloudflare Worker Secret). */
  GEMINI_API_KEY?: string;
  /** Optional OpenAI API key (Cloudflare Worker Secret). */
  OPENAI_API_KEY?: string;
  /** Optional DeepSeek API key (Cloudflare Worker Secret). */
  DEEPSEEK_API_KEY?: string;
  /** Optional xAI API key (Cloudflare Worker Secret). */
  XAI_API_KEY?: string;
  /** Optional OpenRouter API key (Cloudflare Worker Secret). */
  OPENROUTER_API_KEY?: string;
  /**
   * Optional comma-separated Auto priority preference across registered
   * providers. Any configured provider omitted from this list is still
   * dynamically discovered after the preferred entries.
   */
  DEFAULT_PROVIDER_ORDER?: string;
  /** Non-secret Firebase Project ID (gen-lang-client-0699154599). */
  FIREBASE_PROJECT_ID?: string;
  /** Matches existing JARVIS app auth flow (anonymous guest sessions allowed). */
  ALLOW_ANONYMOUS_USERS?: string;
  /** Optional comma-separated extra allowed web origins. */
  ALLOWED_CORS_ORIGINS?: string;
  /** Optional SQLite-backed Durable Object binding for distributed quota/rate-limit state. */
  QUOTA_LEDGER_DO?: DurableObjectNamespaceLike;
  /**
   * Explicit non-production opt-in to allow isolate-local quota/rate-limit
   * fallback when `QUOTA_LEDGER_DO` is unbound. Production fails closed (503).
   */
  ALLOW_ISOLATE_LOCAL_QUOTA?: string;
}

type WorkerSecretEnvKey =
  | "GROQ_API_KEY"
  | "KILO_API_KEY"
  | "GEMINI_API_KEY"
  | "OPENAI_API_KEY"
  | "DEEPSEEK_API_KEY"
  | "XAI_API_KEY"
  | "OPENROUTER_API_KEY";

const DEFAULT_FIREBASE_PROJECT_ID = "gen-lang-client-0699154599";

/**
 * Data-driven registry of OpenAI-compatible upstream providers supported by
 * this Worker. Adding a compatible provider requires only registering its
 * verified endpoints, secret key, and optional aliases here.
 */
const WORKER_PROVIDER_CONFIG: Record<
  WorkerUpstreamProviderId,
  {
    label: string;
    modelsUrl: string;
    chatUrl: string;
    secretKey: WorkerSecretEnvKey;
    aliases?: readonly string[];
  }
> = {
  groq: {
    label: "Groq",
    modelsUrl: "https://api.groq.com/openai/v1/models",
    chatUrl: "https://api.groq.com/openai/v1/chat/completions",
    secretKey: "GROQ_API_KEY",
  },
  kilo: {
    label: "Kilo Gateway",
    modelsUrl: "https://api.kilo.ai/api/gateway/models",
    chatUrl: "https://api.kilo.ai/api/gateway/chat/completions",
    secretKey: "KILO_API_KEY",
    aliases: ["kilo_gateway"],
  },
  openai: {
    label: "OpenAI",
    modelsUrl: "https://api.openai.com/v1/models",
    chatUrl: "https://api.openai.com/v1/chat/completions",
    secretKey: "OPENAI_API_KEY",
  },
  openrouter: {
    label: "OpenRouter",
    modelsUrl: "https://openrouter.ai/api/v1/models",
    chatUrl: "https://openrouter.ai/api/v1/chat/completions",
    secretKey: "OPENROUTER_API_KEY",
  },
  deepseek: {
    label: "DeepSeek",
    modelsUrl: "https://api.deepseek.com/v1/models",
    chatUrl: "https://api.deepseek.com/v1/chat/completions",
    secretKey: "DEEPSEEK_API_KEY",
  },
  xai: {
    label: "xAI",
    modelsUrl: "https://api.x.ai/v1/models",
    chatUrl: "https://api.x.ai/v1/chat/completions",
    secretKey: "XAI_API_KEY",
  },
  gemini: {
    label: "Google Gemini",
    modelsUrl: "https://generativelanguage.googleapis.com/v1beta/openai/models",
    chatUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    secretKey: "GEMINI_API_KEY",
    aliases: ["google_gemini"],
  },
};

const REGISTERED_WORKER_PROVIDERS = Object.keys(
  WORKER_PROVIDER_CONFIG
) as WorkerUpstreamProviderId[];

const PROVIDER_ALIAS_MAP = new Map<string, WorkerUpstreamProviderId>();
for (const id of REGISTERED_WORKER_PROVIDERS) {
  PROVIDER_ALIAS_MAP.set(id, id);
  for (const alias of WORKER_PROVIDER_CONFIG[id].aliases || []) {
    PROVIDER_ALIAS_MAP.set(alias.toLowerCase(), id);
  }
}

function normalizeRequestedProvider(
  raw: unknown
): "auto" | WorkerUpstreamProviderId | "invalid" {
  if (raw === undefined || raw === null || raw === "") return "auto";
  if (typeof raw !== "string") return "invalid";
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized === "auto") return "auto";
  return PROVIDER_ALIAS_MAP.get(normalized) ?? "invalid";
}

function getWorkerProviderSecret(
  env: WorkerEnv,
  provider: WorkerUpstreamProviderId
): string {
  const key = WORKER_PROVIDER_CONFIG[provider].secretKey;
  return (env[key] || "").trim();
}

/**
 * Returns ALL registered providers ordered by DEFAULT_PROVIDER_ORDER preference.
 * Providers not listed in DEFAULT_PROVIDER_ORDER remain eligible and are
 * appended dynamically so Auto mode never locks to a hardcoded subset.
 */
function getWorkerProviderOrder(env: WorkerEnv): WorkerUpstreamProviderId[] {
  const raw = (env.DEFAULT_PROVIDER_ORDER || "").trim();
  const ordered: WorkerUpstreamProviderId[] = [];
  const seen = new Set<WorkerUpstreamProviderId>();
  if (raw) {
    for (const part of raw.split(",")) {
      const norm = normalizeRequestedProvider(part);
      if (norm !== "auto" && norm !== "invalid" && !seen.has(norm)) {
        seen.add(norm);
        ordered.push(norm);
      }
    }
  }
  for (const id of REGISTERED_WORKER_PROVIDERS) {
    if (!seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  return ordered;
}

function resolveWorkerUpstream(
  env: WorkerEnv,
  requested: "auto" | WorkerUpstreamProviderId | "invalid"
):
  | { ok: true; provider: WorkerUpstreamProviderId; apiKey: string; modelsUrl: string; chatUrl: string; label: string }
  | { ok: false; status: number; error: string } {
  if (requested === "invalid") {
    return {
      ok: false,
      status: 400,
      error: `Unsupported AI provider. Allowed values: auto, ${REGISTERED_WORKER_PROVIDERS.join(", ")}.`,
    };
  }
  if (requested === "auto") {
    for (const candidate of getWorkerProviderOrder(env)) {
      const apiKey = getWorkerProviderSecret(env, candidate);
      if (apiKey) {
        const cfg = WORKER_PROVIDER_CONFIG[candidate];
        return {
          ok: true,
          provider: candidate,
          apiKey,
          modelsUrl: cfg.modelsUrl,
          chatUrl: cfg.chatUrl,
          label: cfg.label,
        };
      }
    }
    return {
      ok: false,
      status: 503,
      error: "No AI provider is configured on the server.",
    };
  }
  const apiKey = getWorkerProviderSecret(env, requested);
  const cfg = WORKER_PROVIDER_CONFIG[requested];
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      error: `${cfg.label} API key is not configured on the server.`,
    };
  }
  return {
    ok: true,
    provider: requested,
    apiKey,
    modelsUrl: cfg.modelsUrl,
    chatUrl: cfg.chatUrl,
    label: cfg.label,
  };
}

const MODELS_TIMEOUT_MS = 15_000;
const CHAT_CONNECT_TIMEOUT_MS = 50_000;
const MAX_BODY_BYTES = 1_500_000;

const ALLOWED_ROLES = new Set(["system", "user", "assistant"]);
const SAFE_MODEL_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;

function jsonResponse(params: {
  status: number;
  body: unknown;
  cors: { origin: string | null; allowed: boolean };
  extraHeaders?: Headers;
  requestId?: string;
}): Response {
  const headers = params.extraHeaders ? new Headers(params.extraHeaders) : new Headers();
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  if (params.requestId) {
    headers.set("X-Request-Id", params.requestId);
  }
  applyCorsHeaders(headers, params.cors);
  return new Response(JSON.stringify(params.body), {
    status: params.status,
    headers,
  });
}

function extractBearerToken(request: Request): string {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || "";
}

function parseAllowAnonymous(raw?: string): boolean {
  const normalized = (raw || "").trim().toLowerCase();
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  return true;
}

function parseAllowIsolateLocalQuota(raw?: string): boolean {
  const normalized = (raw || "").trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

async function readBodyWithinLimit(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; status: number; message: string }> {
  const contentLengthHeader = request.headers.get("Content-Length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        status: 413,
        message: "Request payload exceeds the maximum allowed size.",
      };
    }
  }

  if (!request.body) {
    return { ok: true, text: "" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return {
          ok: false,
          status: 413,
          message: "Request payload exceeds the maximum allowed size.",
        };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(combined) };
}

function validateAndBuildChatPayload(
  raw: unknown,
  quotaTier: ManagedQuotaTierConfig
): { ok: true; payload: Record<string, unknown>; stream: boolean } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Request body must be a JSON object." };
  }
  const body = raw as Record<string, unknown>;

  const model = typeof body.model === "string" ? body.model.trim() : "";
  if (!model || !SAFE_MODEL_ID_PATTERN.test(model)) {
    return { ok: false, message: "A valid model identifier is required." };
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return { ok: false, message: "messages must be a non-empty array." };
  }
  if (body.messages.length > quotaTier.maxMessages) {
    return { ok: false, message: `messages cannot exceed ${quotaTier.maxMessages} entries.` };
  }

  const sanitizedMessages: Array<Record<string, unknown>> = [];
  for (const item of body.messages) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, message: "Each message must be an object." };
    }
    const msg = item as Record<string, unknown>;
    const role = typeof msg.role === "string" ? msg.role : "";
    if (!ALLOWED_ROLES.has(role)) {
      return { ok: false, message: "Each message role must be system, user, or assistant." };
    }
    if (typeof msg.content === "string") {
      sanitizedMessages.push({ role, content: msg.content });
    } else if (Array.isArray(msg.content) && msg.content.length > 0 && msg.content.length <= 20) {
      sanitizedMessages.push({ role, content: msg.content });
    } else {
      return { ok: false, message: "Each message must include valid content." };
    }
  }

  const stream = body.stream === true;
  const payload: Record<string, unknown> = {
    model,
    messages: sanitizedMessages,
    ...(stream ? { stream: true } : {}),
  };

  if (body.temperature !== undefined) {
    if (typeof body.temperature !== "number" || !Number.isFinite(body.temperature)) {
      return { ok: false, message: "temperature must be a finite number." };
    }
    payload.temperature = Math.min(Math.max(body.temperature, 0), 2);
  }
  if (body.top_p !== undefined) {
    if (typeof body.top_p !== "number" || !Number.isFinite(body.top_p)) {
      return { ok: false, message: "top_p must be a finite number." };
    }
    payload.top_p = Math.min(Math.max(body.top_p, 0), 1);
  }
  if (body.max_tokens !== undefined) {
    if (typeof body.max_tokens !== "number" || !Number.isFinite(body.max_tokens) || body.max_tokens <= 0) {
      return { ok: false, message: "max_tokens must be a positive number." };
    }
    payload.max_tokens = Math.min(Math.floor(body.max_tokens), quotaTier.maxCompletionTokens);
  }
  if (body.max_completion_tokens !== undefined) {
    if (
      typeof body.max_completion_tokens !== "number" ||
      !Number.isFinite(body.max_completion_tokens) ||
      body.max_completion_tokens <= 0
    ) {
      return { ok: false, message: "max_completion_tokens must be a positive number." };
    }
    payload.max_completion_tokens = Math.min(
      Math.floor(body.max_completion_tokens),
      quotaTier.maxCompletionTokens
    );
  }
  if (body.presence_penalty !== undefined) {
    if (typeof body.presence_penalty !== "number" || !Number.isFinite(body.presence_penalty)) {
      return { ok: false, message: "presence_penalty must be a finite number." };
    }
    payload.presence_penalty = Math.min(Math.max(body.presence_penalty, -2), 2);
  }
  if (body.frequency_penalty !== undefined) {
    if (typeof body.frequency_penalty !== "number" || !Number.isFinite(body.frequency_penalty)) {
      return { ok: false, message: "frequency_penalty must be a finite number." };
    }
    payload.frequency_penalty = Math.min(Math.max(body.frequency_penalty, -2), 2);
  }
  if (
    typeof body.stop === "string" ||
    (Array.isArray(body.stop) &&
      body.stop.length <= 4 &&
      body.stop.every((s) => typeof s === "string"))
  ) {
    payload.stop = body.stop;
  }
  if (
    body.response_format &&
    typeof body.response_format === "object" &&
    !Array.isArray(body.response_format)
  ) {
    payload.response_format = body.response_format;
  }

  return { ok: true, payload, stream };
}

function combineSignals(
  externalSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal
): AbortSignal {
  if (!externalSignal) return timeoutSignal;
  if (externalSignal.aborted) return externalSignal;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  externalSignal.addEventListener("abort", onAbort, { once: true });
  timeoutSignal.addEventListener("abort", onAbort, { once: true });
  return controller.signal;
}

function normalizePathname(rawPath: string): string {
  const cleaned = rawPath.replace(/\/+$/, "") || "/";
  if (cleaned === "/v1/models") return "/models";
  if (cleaned === "/v1/chat/completions") return "/chat/completions";
  return cleaned;
}

export interface WorkerExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export async function handleWorkerRequest(
  request: Request,
  env: WorkerEnv,
  fetcher: typeof fetch = fetch,
  ctx?: WorkerExecutionContextLike
): Promise<Response> {
  if (request.method === "OPTIONS") {
    const preflightRes = handleCorsPreflight(request, env.ALLOWED_CORS_ORIGINS);
    if (preflightRes.status === 403) {
      const origin = sanitizeErrorText(request.headers.get("Origin") || "unknown");
      console.warn(
        `[jarvis-managed-ai] CORS preflight rejected origin=${origin} path=${new URL(request.url).pathname}`
      );
    }
    return preflightRes;
  }

  const cors = resolveCorsOrigin(request, env.ALLOWED_CORS_ORIGINS);
  const url = new URL(request.url);
  const pathname = normalizePathname(url.pathname);
  const incomingReqId = (request.headers.get("X-Request-Id") || "").trim();
  const requestId = /^[A-Za-z0-9._:-]{8,96}$/.test(incomingReqId)
    ? incomingReqId
    : generateWorkerRequestId();

  const platformConfig = resolveWorkerPlatformConfig(env);

  if (pathname === "/health" && request.method === "GET") {
    return jsonResponse({
      status: 200,
      body: {
        ok: true,
        service: "jarvis-managed-ai",
        company: platformConfig.identity.company,
        product: platformConfig.identity.product,
        maintenance: platformConfig.maintenance.enabled,
        requestId,
      },
      cors,
      requestId,
    });
  }

  const isConfigRoute = pathname === "/config";
  const isModelsRoute = pathname === "/models";
  const isChatRoute = pathname === "/chat/completions";
  const isSearchRoute = pathname === "/search";
  if (!isConfigRoute && !isModelsRoute && !isChatRoute && !isSearchRoute) {
    return jsonResponse({
      status: 404,
      body: { error: "Not found.", errorType: "model" },
      cors,
      requestId,
    });
  }

  if ((isConfigRoute || isModelsRoute) && request.method !== "GET") {
    return jsonResponse({
      status: 405,
      body: { error: "Method not allowed.", errorType: "unsupported" },
      cors,
      requestId,
    });
  }
  if ((isChatRoute || isSearchRoute) && request.method !== "POST") {
    return jsonResponse({
      status: 405,
      body: { error: "Method not allowed.", errorType: "unsupported" },
      cors,
      requestId,
    });
  }

  if (cors.origin && !cors.allowed) {
    console.warn(
      `[jarvis-managed-ai] CORS rejected origin=${sanitizeErrorText(cors.origin)} method=${request.method} path=${pathname}`
    );
    return jsonResponse({
      status: 403,
      body: { error: "Origin not allowed.", errorType: "auth" },
      cors,
      requestId,
    });
  }

  const projectId = (env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
  const allowAnonymous = parseAllowAnonymous(env.ALLOW_ANONYMOUS_USERS);
  const token = extractBearerToken(request);

  if (isConfigRoute) {
    let callerIsAdmin = false;
    if (token) {
      try {
        const maybeCaller = await verifyFirebaseIdToken({
          token,
          projectId,
          allowAnonymous,
          fetcher,
        });
        callerIsAdmin = isAdminCaller(maybeCaller, platformConfig);
      } catch {
        // Keep public config accessible without revealing auth/admin internals
        callerIsAdmin = false;
      }
    }
    return jsonResponse({
      status: 200,
      body: buildPublicPlatformConfigPayload(platformConfig, { isAdmin: callerIsAdmin }),
      cors,
    });
  }

  let caller: VerifiedFirebaseToken;
  try {
    caller = await verifyFirebaseIdToken({
      token,
      projectId,
      allowAnonymous,
      fetcher,
    });
  } catch (err) {
    if (err instanceof FirebaseAuthError) {
      console.warn(
        `[jarvis-managed-ai] auth rejected status=${err.status} path=${pathname} hasToken=${Boolean(token)} reason=${sanitizeErrorText(err.message)}`
      );
      return jsonResponse({
        status: err.status,
        body: { error: err.message, errorType: "auth" },
        cors,
        requestId,
      });
    }
    console.warn(
      `[jarvis-managed-ai] auth verifier error path=${pathname} reason=${sanitizeErrorText(err instanceof Error ? err.message : "unknown")}`
    );
    return jsonResponse({
      status: 503,
      body: {
        error: "Unable to verify authentication right now. Please retry shortly.",
        errorType: "other",
      },
      cors,
      requestId,
    });
  }

  const callerIsAdmin = isAdminCaller(caller, platformConfig);
  const quotaTier = callerIsAdmin
    ? platformConfig.quotas.admin
    : platformConfig.quotas.user;

  if (isChatRoute && platformConfig.maintenance.enabled && !callerIsAdmin) {
    return jsonResponse({
      status: 503,
      body: {
        error: platformConfig.maintenance.message,
        errorType: "other",
        maintenance: true,
      },
      cors,
      requestId,
    });
  }

  const requestedQueryProvider = normalizeRequestedProvider(url.searchParams.get("provider"));
  if (!isSearchRoute && requestedQueryProvider === "invalid") {
    return jsonResponse({
      status: 400,
      body: {
        error: `Unsupported AI provider. Allowed values: auto, ${REGISTERED_WORKER_PROVIDERS.join(", ")}.`,
        errorType: "unsupported",
        requestId,
      },
      cors,
      requestId,
    });
  }
  const preliminaryUpstream = isSearchRoute
    ? null
    : resolveWorkerUpstream(env, isModelsRoute ? requestedQueryProvider : "auto");
  if (!isSearchRoute && preliminaryUpstream && !preliminaryUpstream.ok) {
    console.warn(
      `[jarvis-managed-ai] upstream credential missing path=${pathname} status=${preliminaryUpstream.status}`
    );
    return jsonResponse({
      status: preliminaryUpstream.status,
      body: {
        error:
          isModelsRoute && requestedQueryProvider !== "auto"
            ? preliminaryUpstream.error
            : "JARVIS AI is temporarily unavailable.",
        errorType: preliminaryUpstream.status === 400 ? "unsupported" : "other",
        requestId,
      },
      cors,
      requestId,
    });
  }

  const rateLimitPerMin = isModelsRoute
    ? quotaTier.modelsRequestsPerMinute
    : quotaTier.requestsPerMinute;
  const allowIsolateLocalQuota = parseAllowIsolateLocalQuota(env.ALLOW_ISOLATE_LOCAL_QUOTA);
  let rateAllowed = true;
  let retryAfterSeconds = 0;
  if (env.QUOTA_LEDGER_DO) {
    try {
      const stub = env.QUOTA_LEDGER_DO.get(env.QUOTA_LEDGER_DO.idFromName(caller.uid));
      const rateRes = await stub.fetch("https://quota-ledger.internal/rate-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          routeKey: pathname,
          limit: rateLimitPerMin,
          windowMs: 60_000,
        }),
      });
      if (!rateRes.ok && rateRes.status !== 429) {
        return jsonResponse({
          status: 503,
          body: {
            error: "Rate limiter is temporarily unavailable. Please retry shortly.",
            errorType: "other",
            requestId,
          },
          cors,
          requestId,
        });
      }
      const rateBody = (await rateRes.json().catch(() => ({}))) as {
        allowed?: boolean;
        retryAfterSeconds?: number;
      };
      rateAllowed = Boolean(rateBody.allowed);
      retryAfterSeconds = Number(rateBody.retryAfterSeconds ?? 1);
    } catch {
      return jsonResponse({
        status: 503,
        body: {
          error: "Rate limiter is temporarily unavailable. Please retry shortly.",
          errorType: "other",
          requestId,
        },
        cors,
        requestId,
      });
    }
  } else if (!allowIsolateLocalQuota) {
    console.warn(
      `[jarvis-managed-ai] quota ledger binding missing path=${pathname} requestId=${requestId} status=503`
    );
    const unavailableHeaders = new Headers();
    unavailableHeaders.set("X-Jarvis-Quota-Mode", "unavailable");
    return jsonResponse({
      status: 503,
      body: {
        error: "Quota enforcement is temporarily unavailable.",
        code: "quota_unavailable",
        errorType: "other",
        requestId,
      },
      cors,
      extraHeaders: unavailableHeaders,
      requestId,
    });
  } else {
    const rate = checkSlidingWindowRateLimit({
      key: `${pathname}:${caller.uid}`,
      limit: rateLimitPerMin,
      windowMs: 60_000,
    });
    rateAllowed = rate.allowed;
    retryAfterSeconds = rate.retryAfterSeconds;
  }
  if (!rateAllowed) {
    const headers = new Headers();
    headers.set("Retry-After", String(retryAfterSeconds));
    return jsonResponse({
      status: 429,
      body: {
        error: "Too many requests. Please wait a moment and try again.",
        errorType: "quota",
      },
      cors,
      extraHeaders: headers,
      requestId,
    });
  }

  if (isSearchRoute) {
    const contentTypeHeader = (request.headers.get("Content-Type") || "").toLowerCase();
    if (contentTypeHeader && !contentTypeHeader.includes("application/json")) {
      return jsonResponse({
        status: 415,
        body: { error: "Content-Type must be application/json.", errorType: "unsupported", requestId },
        cors,
        requestId,
      });
    }
    const bodyRead = await readBodyWithinLimit(request, 32_000);
    if (!bodyRead.ok) {
      return jsonResponse({
        status: bodyRead.status,
        body: { error: bodyRead.message, errorType: "unsupported", requestId },
        cors,
        requestId,
      });
    }
    let parsed: Record<string, unknown>;
    try {
      const raw = JSON.parse(bodyRead.text || "");
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not object");
      parsed = raw as Record<string, unknown>;
    } catch {
      return jsonResponse({
        status: 400,
        body: { error: "Request body must contain valid JSON.", errorType: "unsupported", requestId },
        cors,
        requestId,
      });
    }
    const query = typeof parsed.query === "string" ? parsed.query : "";
    const rawProvider = typeof parsed.provider === "string" ? parsed.provider.trim().toLowerCase() : "auto";
    if (rawProvider && rawProvider !== "auto" && rawProvider !== "tavily" && rawProvider !== "brave" && rawProvider !== "exa") {
      return jsonResponse({
        status: 400,
        body: { error: "Unsupported search provider. Allowed: auto, tavily, brave, exa.", errorType: "unsupported", requestId },
        cors,
        requestId,
      });
    }
    const searchRes = await handleWorkerSearch({
      env,
      query,
      provider: (rawProvider || "auto") as "auto" | WorkerSearchProviderId,
      maxResults: typeof parsed.maxResults === "number" ? parsed.maxResults : undefined,
      fetcher,
    });
    if (!searchRes.ok) {
      return jsonResponse({
        status: searchRes.status,
        body: { error: searchRes.error, provider: searchRes.provider, errorType: "other", requestId },
        cors,
        requestId,
      });
    }
    const searchHeaders = new Headers();
    searchHeaders.set("X-Jarvis-Provider", searchRes.provider);
    return jsonResponse({
      status: 200,
      body: {
        provider: searchRes.provider,
        fallbackUsed: searchRes.fallbackUsed,
        results: searchRes.results,
        requestId,
      },
      cors,
      extraHeaders: searchHeaders,
      requestId,
    });
  }

  if (isModelsRoute) {
    const target = preliminaryUpstream && preliminaryUpstream.ok ? preliminaryUpstream : null;
    if (!target) {
      return jsonResponse({
        status: 503,
        body: { error: "JARVIS AI is temporarily unavailable.", errorType: "other", requestId },
        cors,
        requestId,
      });
    }
    const timeoutCtrl = new AbortController();
    const timer = setTimeout(() => timeoutCtrl.abort(), MODELS_TIMEOUT_MS);
    try {
      const upstream = await fetcher(target.modelsUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${target.apiKey}`,
          Accept: "application/json",
        },
        signal: combineSignals(request.signal, timeoutCtrl.signal),
      });

      const passthroughHeaders = new Headers();
      copySafeRateLimitHeaders(upstream.headers, passthroughHeaders);
      passthroughHeaders.set("X-Jarvis-Provider", target.provider);

      const rawPayload = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        const mappedStatus = mapUpstreamErrorStatus(upstream.status);
        const safeMsg = safeUpstreamErrorMessage(upstream.status, rawPayload, [target.apiKey]);
        console.warn(
          `[jarvis-managed-ai] upstream /models error provider=${target.provider} upstreamStatus=${upstream.status} mappedStatus=${mappedStatus} detail=${sanitizeErrorText(safeMsg, [target.apiKey])}`
        );
        return jsonResponse({
          status: mappedStatus,
          body: {
            error: safeMsg,
            errorType:
              upstream.status === 429
                ? "quota"
                : upstream.status === 404
                  ? "model"
                  : "other",
          },
          cors,
          extraHeaders: passthroughHeaders,
        });
      }

      return jsonResponse({
        status: 200,
        body: rawPayload,
        cors,
        extraHeaders: passthroughHeaders,
      });
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === "AbortError";
      console.warn(
        `[jarvis-managed-ai] upstream /models fetch failed provider=${target.provider} isTimeout=${isTimeout}`
      );
      return jsonResponse({
        status: isTimeout ? 504 : 502,
        body: {
          error: isTimeout
            ? "Model discovery timed out. Please retry."
            : "Unable to reach JARVIS AI upstream service.",
          errorType: "network",
        },
        cors,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  // POST /chat/completions
  const contentTypeHeader = (request.headers.get("Content-Type") || "").toLowerCase();
  if (contentTypeHeader && !contentTypeHeader.includes("application/json")) {
    return jsonResponse({
      status: 415,
      body: { error: "Content-Type must be application/json.", errorType: "unsupported" },
      cors,
      requestId,
    });
  }

  const bodyRead = await readBodyWithinLimit(request, MAX_BODY_BYTES);
  if (!bodyRead.ok) {
    return jsonResponse({
      status: bodyRead.status,
      body: { error: bodyRead.message, errorType: "unsupported" },
      cors,
      requestId,
    });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(bodyRead.text || "");
  } catch {
    return jsonResponse({
      status: 400,
      body: { error: "Request body must contain valid JSON.", errorType: "unsupported" },
      cors,
      requestId,
    });
  }

  const requestedChatProvider = normalizeRequestedProvider(
    (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)
      ? (parsedJson as Record<string, unknown>).provider
      : undefined) ?? url.searchParams.get("provider")
  );
  const resolvedChatUpstream = resolveWorkerUpstream(env, requestedChatProvider);
  if (!resolvedChatUpstream.ok) {
    return jsonResponse({
      status: resolvedChatUpstream.status,
      body: {
        error: resolvedChatUpstream.error,
        errorType: resolvedChatUpstream.status === 400 ? "unsupported" : "other",
        requestId,
      },
      cors,
      requestId,
    });
  }

  const validated = validateAndBuildChatPayload(parsedJson, quotaTier);
  if (!validated.ok) {
    return jsonResponse({
      status: 400,
      body: { error: validated.message, errorType: "unsupported" },
      cors,
      requestId,
    });
  }

  // Server-side authoritative identity injection ensures consistent creator/company
  // answers across all models and clients, even if a client omits or truncates system context.
  validated.payload.messages = injectIdentityIntoMessages(
    validated.payload.messages as Array<Record<string, unknown>>,
    platformConfig.identity
  );

  // Atomic UTC quota reservation (Durable Object required in production;
  // explicit opt-in isolate-local fallback for local dev/tests only).
  let quotaReservation: Awaited<ReturnType<typeof reserveWorkerQuotaDistributed>>;
  try {
    quotaReservation = await reserveWorkerQuotaDistributed({
      uid: caller.uid,
      dailyLimit: quotaTier.dailyRequests,
      monthlyLimit: quotaTier.monthlyRequests,
      // Request IDs are client-controlled correlation data. Quota reservations
      // always receive a fresh server-generated identity.
      reservationId: generateWorkerRequestId(),
      ledgerNamespace: env.QUOTA_LEDGER_DO,
      allowIsolateLocalFallback: allowIsolateLocalQuota,
    });
  } catch (err) {
    console.warn(
      `[jarvis-managed-ai] quota reservation failed requestId=${requestId} reason=${sanitizeErrorText(err instanceof Error ? err.message : "unknown")}`
    );
    const unavailableHeaders = new Headers();
    unavailableHeaders.set("X-Jarvis-Quota-Mode", env.QUOTA_LEDGER_DO ? "distributed" : "unavailable");
    return jsonResponse({
      status: 503,
      body: {
        error: "Quota service is temporarily unavailable. Please retry shortly.",
        code: "quota_unavailable",
        errorType: "other",
        requestId,
      },
      cors,
      extraHeaders: unavailableHeaders,
      requestId,
    });
  }
  if (!quotaReservation.ok) {
    const quotaHeaders = new Headers();
    quotaHeaders.set(
      "X-Jarvis-Quota-Mode",
      quotaReservation.distributed ? "distributed" : "isolate-local"
    );
    return jsonResponse({
      status: 429,
      body: {
        error:
          quotaReservation.scope === "daily"
            ? "Daily AI request quota exceeded. Quota resets at 00:00 UTC."
            : "Monthly AI request quota exceeded.",
        code: "quota_exceeded",
        errorType: "quota",
        scope: quotaReservation.scope,
        limit: quotaReservation.limit,
        resetAt: quotaReservation.resetAt,
        requestId,
      },
      cors,
      extraHeaders: quotaHeaders,
      requestId,
    });
  }

  const COMMIT_MAX_ATTEMPTS = 3;
  const COMMIT_BACKOFF_MS = [25, 75];
  let reservationSettlementAttempted = false;
  const releaseQuotaOnce = async (): Promise<void> => {
    if (reservationSettlementAttempted) return;
    reservationSettlementAttempted = true;
    try {
      await quotaReservation.release();
    } catch (err) {
      console.warn(
        JSON.stringify({
          level: "warn",
          event: "quota_release_failed",
          requestId,
          provider: resolvedChatUpstream.provider,
          quotaMode: quotaReservation.distributed ? "distributed" : "isolate-local",
          reason: sanitizeErrorText(err instanceof Error ? err.message : "unknown"),
        })
      );
    }
  };
  const commitQuotaOnce = async (): Promise<void> => {
    if (reservationSettlementAttempted) return;
    reservationSettlementAttempted = true;
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= COMMIT_MAX_ATTEMPTS; attempt += 1) {
      try {
        await quotaReservation.commit();
        return;
      } catch (err) {
        lastError = err;
        if (attempt < COMMIT_MAX_ATTEMPTS) {
          const delayMs = COMMIT_BACKOFF_MS[attempt - 1] ?? 75;
          await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }
    // Emit structured, PII-free alertable log. The durable reservation remains
    // in `quota_inflight` and is reconciled (charged once, never dropped) by the
    // Durable Object on subsequent reserve calls if retries also fail.
    console.error(
      JSON.stringify({
        level: "error",
        event: "quota_commit_exhausted",
        requestId,
        provider: resolvedChatUpstream.provider,
        quotaMode: quotaReservation.distributed ? "distributed" : "isolate-local",
        attempts: COMMIT_MAX_ATTEMPTS,
        reason: sanitizeErrorText(lastError instanceof Error ? lastError.message : "unknown"),
      })
    );
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(
        quotaReservation.commit().catch((bgErr) => {
          console.error(
            JSON.stringify({
              level: "error",
              event: "quota_commit_background_retry_failed",
              requestId,
              provider: resolvedChatUpstream.provider,
              reason: sanitizeErrorText(bgErr instanceof Error ? bgErr.message : "unknown"),
            })
          );
        })
      );
    }
  };

  const timeoutCtrl = new AbortController();
  const timer = setTimeout(() => timeoutCtrl.abort(), CHAT_CONNECT_TIMEOUT_MS);
  try {
    const upstream = await fetcher(resolvedChatUpstream.chatUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resolvedChatUpstream.apiKey}`,
        "Content-Type": "application/json",
        Accept: validated.stream ? "text/event-stream" : "application/json",
        "X-Request-Id": requestId,
      },
      body: JSON.stringify(validated.payload),
      signal: combineSignals(request.signal, timeoutCtrl.signal),
    });

    const passthroughHeaders = new Headers();
    copySafeRateLimitHeaders(upstream.headers, passthroughHeaders);
    passthroughHeaders.set("X-Request-Id", requestId);
    passthroughHeaders.set("X-Jarvis-Provider", resolvedChatUpstream.provider);
    passthroughHeaders.set("X-Jarvis-Model", String(validated.payload.model || ""));
    passthroughHeaders.set(
      "X-Jarvis-Quota-Mode",
      quotaReservation.distributed ? "distributed" : "isolate-local"
    );

    if (!upstream.ok) {
      await releaseQuotaOnce();
      const errPayload = await upstream
        .json()
        .catch(async () => await upstream.text().catch(() => ""));
      const mappedStatus = mapUpstreamErrorStatus(upstream.status);
      const safeMsg = safeUpstreamErrorMessage(upstream.status, errPayload, [resolvedChatUpstream.apiKey]);
      console.warn(
        `[jarvis-managed-ai] upstream /chat/completions error requestId=${requestId} provider=${resolvedChatUpstream.provider} upstreamStatus=${upstream.status} mappedStatus=${mappedStatus} model=${validated.payload.model} detail=${sanitizeErrorText(safeMsg, [resolvedChatUpstream.apiKey])}`
      );
      return jsonResponse({
        status: mappedStatus,
        body: {
          error: safeMsg,
          requestId,
          errorType:
            upstream.status === 429
              ? "quota"
              : upstream.status === 404
                ? "model"
                : upstream.status === 400 || upstream.status === 422
                  ? "unsupported"
                  : "other",
        },
        cors,
        extraHeaders: passthroughHeaders,
        requestId,
      });
    }

    await commitQuotaOnce();

    const upstreamContentType = (upstream.headers.get("Content-Type") || "").toLowerCase();
    if (upstreamContentType.includes("text/event-stream") && upstream.body) {
      // Initial connection succeeded; let active SSE stream run without cutting it off mid-sentence.
      clearTimeout(timer);
      passthroughHeaders.set("Content-Type", "text/event-stream; charset=utf-8");
      passthroughHeaders.set("Cache-Control", "no-cache, no-transform");
      applyCorsHeaders(passthroughHeaders, cors);
      return new Response(upstream.body, {
        status: 200,
        headers: passthroughHeaders,
      });
    }

    const data = await upstream.json().catch(() => ({}));
    return jsonResponse({
      status: 200,
      body: data,
      cors,
      extraHeaders: passthroughHeaders,
      requestId,
    });
  } catch (err) {
    await releaseQuotaOnce();
    const isTimeout = err instanceof Error && err.name === "AbortError";
    console.warn(
      `[jarvis-managed-ai] upstream /chat/completions fetch failed requestId=${requestId} isTimeout=${isTimeout} model=${validated.payload.model}`
    );
    return jsonResponse({
      status: isTimeout ? 504 : 502,
      body: {
        error: isTimeout
          ? "JARVIS AI request timed out. Please retry."
          : "Unable to reach JARVIS AI upstream service.",
        errorType: "network",
        requestId,
      },
      cors,
      requestId,
    });
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx?: WorkerExecutionContextLike
  ): Promise<Response> {
    return handleWorkerRequest(request, env, fetch, ctx);
  },
};

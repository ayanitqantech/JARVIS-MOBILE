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
import { checkSlidingWindowRateLimit } from "./rateLimit";
import {
  copySafeRateLimitHeaders,
  mapUpstreamErrorStatus,
  sanitizeErrorText,
  safeUpstreamErrorMessage,
} from "./sanitize";

export interface WorkerEnv extends WorkerPlatformConfigEnv {
  /** Stored exclusively as a Cloudflare Worker Secret. */
  GROQ_API_KEY?: string;
  /** Non-secret Firebase Project ID (gen-lang-client-0699154599). */
  FIREBASE_PROJECT_ID?: string;
  /** Matches existing JARVIS app auth flow (anonymous guest sessions allowed). */
  ALLOW_ANONYMOUS_USERS?: string;
  /** Optional comma-separated extra allowed web origins. */
  ALLOWED_CORS_ORIGINS?: string;
}

const DEFAULT_FIREBASE_PROJECT_ID = "gen-lang-client-0699154599";
const GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";
const GROQ_CHAT_COMPLETIONS_URL = "https://api.groq.com/openai/v1/chat/completions";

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
}): Response {
  const headers = params.extraHeaders ? new Headers(params.extraHeaders) : new Headers();
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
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

export async function handleWorkerRequest(
  request: Request,
  env: WorkerEnv,
  fetcher: typeof fetch = fetch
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
      },
      cors,
    });
  }

  const isConfigRoute = pathname === "/config";
  const isModelsRoute = pathname === "/models";
  const isChatRoute = pathname === "/chat/completions";
  if (!isConfigRoute && !isModelsRoute && !isChatRoute) {
    return jsonResponse({
      status: 404,
      body: { error: "Not found.", errorType: "model" },
      cors,
    });
  }

  if ((isConfigRoute || isModelsRoute) && request.method !== "GET") {
    return jsonResponse({
      status: 405,
      body: { error: "Method not allowed.", errorType: "unsupported" },
      cors,
    });
  }
  if (isChatRoute && request.method !== "POST") {
    return jsonResponse({
      status: 405,
      body: { error: "Method not allowed.", errorType: "unsupported" },
      cors,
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
    });
  }

  const groqApiKey = (env.GROQ_API_KEY || "").trim();
  if (!groqApiKey) {
    console.warn(
      `[jarvis-managed-ai] upstream credential missing path=${pathname} status=503`
    );
    return jsonResponse({
      status: 503,
      body: {
        error: "JARVIS AI is temporarily unavailable.",
        errorType: "other",
      },
      cors,
    });
  }

  const rateLimitPerMin = isModelsRoute
    ? quotaTier.modelsRequestsPerMinute
    : quotaTier.requestsPerMinute;
  const rate = checkSlidingWindowRateLimit({
    key: `${pathname}:${caller.uid}`,
    limit: rateLimitPerMin,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    const headers = new Headers();
    headers.set("Retry-After", String(rate.retryAfterSeconds));
    return jsonResponse({
      status: 429,
      body: {
        error: "Too many requests. Please wait a moment and try again.",
        errorType: "quota",
      },
      cors,
      extraHeaders: headers,
    });
  }

  if (isModelsRoute) {
    const timeoutCtrl = new AbortController();
    const timer = setTimeout(() => timeoutCtrl.abort(), MODELS_TIMEOUT_MS);
    try {
      const upstream = await fetcher(GROQ_MODELS_URL, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${groqApiKey}`,
          Accept: "application/json",
        },
        signal: combineSignals(request.signal, timeoutCtrl.signal),
      });

      const passthroughHeaders = new Headers();
      copySafeRateLimitHeaders(upstream.headers, passthroughHeaders);

      const rawPayload = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        const mappedStatus = mapUpstreamErrorStatus(upstream.status);
        const safeMsg = safeUpstreamErrorMessage(upstream.status, rawPayload, [groqApiKey]);
        console.warn(
          `[jarvis-managed-ai] upstream /models error upstreamStatus=${upstream.status} mappedStatus=${mappedStatus} detail=${sanitizeErrorText(safeMsg, [groqApiKey])}`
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
        `[jarvis-managed-ai] upstream /models fetch failed isTimeout=${isTimeout}`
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
    });
  }

  const bodyRead = await readBodyWithinLimit(request, MAX_BODY_BYTES);
  if (!bodyRead.ok) {
    return jsonResponse({
      status: bodyRead.status,
      body: { error: bodyRead.message, errorType: "unsupported" },
      cors,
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
    });
  }

  const validated = validateAndBuildChatPayload(parsedJson, quotaTier);
  if (!validated.ok) {
    return jsonResponse({
      status: 400,
      body: { error: validated.message, errorType: "unsupported" },
      cors,
    });
  }

  // Server-side authoritative identity injection ensures consistent creator/company
  // answers across all models and clients, even if a client omits or truncates system context.
  validated.payload.messages = injectIdentityIntoMessages(
    validated.payload.messages as Array<Record<string, unknown>>,
    platformConfig.identity
  );

  const timeoutCtrl = new AbortController();
  const timer = setTimeout(() => timeoutCtrl.abort(), CHAT_CONNECT_TIMEOUT_MS);
  try {
    const upstream = await fetcher(GROQ_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${groqApiKey}`,
        "Content-Type": "application/json",
        Accept: validated.stream ? "text/event-stream" : "application/json",
      },
      body: JSON.stringify(validated.payload),
      signal: combineSignals(request.signal, timeoutCtrl.signal),
    });

    const passthroughHeaders = new Headers();
    copySafeRateLimitHeaders(upstream.headers, passthroughHeaders);

    if (!upstream.ok) {
      const errPayload = await upstream
        .json()
        .catch(async () => await upstream.text().catch(() => ""));
      const mappedStatus = mapUpstreamErrorStatus(upstream.status);
      const safeMsg = safeUpstreamErrorMessage(upstream.status, errPayload, [groqApiKey]);
      console.warn(
        `[jarvis-managed-ai] upstream /chat/completions error upstreamStatus=${upstream.status} mappedStatus=${mappedStatus} model=${validated.payload.model} detail=${sanitizeErrorText(safeMsg, [groqApiKey])}`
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
                : upstream.status === 400 || upstream.status === 422
                  ? "unsupported"
                  : "other",
        },
        cors,
        extraHeaders: passthroughHeaders,
      });
    }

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
    });
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "AbortError";
    console.warn(
      `[jarvis-managed-ai] upstream /chat/completions fetch failed isTimeout=${isTimeout} model=${validated.payload.model}`
    );
    return jsonResponse({
      status: isTimeout ? 504 : 502,
      body: {
        error: isTimeout
          ? "JARVIS AI request timed out. Please retry."
          : "Unable to reach JARVIS AI upstream service.",
        errorType: "network",
      },
      cors,
    });
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env);
  },
};

import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type {
  NormalizedApiErrorResponse,
  ProviderCircuitState,
  ProviderHealthSnapshot,
} from "../../src/types/platformMilestones";

export interface TracedRequest extends Request {
  requestId?: string;
}

const REQUEST_ID_HEADER = "X-Request-Id";
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{8,96}$/;

export function createRequestId(): string {
  return `jarvis_${crypto.randomBytes(12).toString("hex")}`;
}

export function resolveRequestId(rawHeader?: string | string[]): string {
  const candidate = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const trimmed = (candidate || "").trim();
  if (trimmed && SAFE_REQUEST_ID_PATTERN.test(trimmed)) {
    return trimmed;
  }
  return createRequestId();
}

export function requestTracingMiddleware(
  req: TracedRequest,
  res: Response,
  next: NextFunction
): void {
  const id = resolveRequestId(req.headers["x-request-id"]);
  req.requestId = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  next();
}

export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
      "[REDACTED_PRIVATE_KEY]"
    )
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(
      /\b(AIza[0-9A-Za-z\-_]{12,}|ya29\.[0-9A-Za-z\-._]{12,}|gsk_[0-9A-Za-z]{12,}|ghp_[0-9A-Za-z]{12,}|github_pat_[0-9A-Za-z_]{12,}|AKIA[0-9A-Z]{12,}|sk-or-v1-[0-9A-Za-z\-_]{12,}|sk-or-[0-9A-Za-z\-_]{12,}|sk-ant-[0-9A-Za-z\-_]{12,}|sk-[0-9A-Za-z\-_]{12,}|sk_[0-9A-Za-z\-_]{12,}|hf_[0-9A-Za-z]{12,}|cf_[0-9A-Za-z]{12,})\b/g,
      "[REDACTED_KEY]"
    )
    .replace(
      /"(api[_-]?key|token|secret|password|authorization)"\s*:\s*"[^"]*"/gi,
      '"$1":"[REDACTED]"'
    )
    .replace(/(api[_-]?key|token|secret|password|authorization)=([^&\s]+)/gi, "$1=[REDACTED]");

  for (const secret of extraSecrets) {
    const clean = secret.trim();
    if (clean.length >= 6) {
      out = out.split(clean).join("[REDACTED]");
    }
  }
  return out.slice(0, 500);
}

function sanitizeLogValue(value: unknown, extraSecrets: string[], depth = 0): unknown {
  if (depth > 4) return "[MAX_DEPTH]";
  if (typeof value === "string") return redactSecrets(value, extraSecrets);
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogValue(item, extraSecrets, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      if (/key|secret|token|password|auth/i.test(k) && v !== undefined && v !== null) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeLogValue(v, extraSecrets, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export type LogLevel = "info" | "warn" | "error";

export function logStructured(
  level: LogLevel,
  event: string,
  meta: Record<string, unknown> = {},
  extraSecrets: string[] = []
): void {
  const sanitizedMeta = sanitizeLogValue(meta, extraSecrets, 0) as Record<string, unknown>;
  const entry = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...sanitizedMeta,
  });
  if (level === "error") {
    console.error(entry);
  } else if (level === "warn") {
    console.warn(entry);
  } else {
    console.info(entry);
  }
}

export function normalizeApiError(params: {
  message: string;
  code: string;
  statusCode: number;
  requestId: string;
  errorType?: NormalizedApiErrorResponse["errorType"];
  retryable?: boolean;
  retryAfterSeconds?: number;
  extraSecrets?: string[];
}): NormalizedApiErrorResponse {
  const inferredType: NormalizedApiErrorResponse["errorType"] =
    params.errorType ||
    (params.statusCode === 401 || params.statusCode === 403
      ? "auth"
      : params.statusCode === 429
        ? "quota"
        : params.statusCode === 404
          ? "model"
          : params.statusCode === 400 || params.statusCode === 415
            ? "unsupported"
            : params.statusCode === 502 || params.statusCode === 504 || params.statusCode === 408
              ? "network"
              : "other");

  return {
    error: redactSecrets(params.message, params.extraSecrets),
    code: params.code,
    errorType: inferredType,
    statusCode: params.statusCode,
    requestId: params.requestId,
    retryable:
      params.retryable ??
      (params.statusCode === 429 ||
        params.statusCode === 502 ||
        params.statusCode === 503 ||
        params.statusCode === 504 ||
        params.statusCode === 408),
    ...(params.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: Math.max(1, Math.ceil(params.retryAfterSeconds)) }
      : {}),
  };
}

export function parseRetryAfterSeconds(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.min(300, Math.ceil(numeric));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diffSec = Math.ceil((dateMs - Date.now()) / 1000);
    if (diffSec > 0) return Math.min(300, diffSec);
  }
  return undefined;
}

interface InternalCircuitEntry {
  state: ProviderCircuitState;
  consecutiveFailures: number;
  lastFailureAtMs: number | null;
  lastSuccessAtMs: number | null;
  openUntilMs: number | null;
  totalRequests: number;
  totalFailures: number;
  latencySamplesMs: number[];
}

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
}

/**
 * In-memory per-provider circuit breaker & health registry.
 * Transitions: closed -> open (after N failures) -> half_open (after cooldown) -> closed on success.
 */
export class ProviderCircuitBreakerRegistry {
  private readonly entries = new Map<string, InternalCircuitEntry>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 3);
    this.cooldownMs = Math.max(1_000, options.cooldownMs ?? 30_000);
  }

  private getOrCreate(providerId: string): InternalCircuitEntry {
    const key = providerId.trim().toLowerCase();
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        state: "closed",
        consecutiveFailures: 0,
        lastFailureAtMs: null,
        lastSuccessAtMs: null,
        openUntilMs: null,
        totalRequests: 0,
        totalFailures: 0,
        latencySamplesMs: [],
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  canExecute(providerId: string, nowMs = Date.now()): boolean {
    const entry = this.getOrCreate(providerId);
    if (entry.state === "closed" || entry.state === "half_open") {
      return true;
    }
    if (entry.openUntilMs !== null && nowMs >= entry.openUntilMs) {
      entry.state = "half_open";
      entry.openUntilMs = null;
      return true;
    }
    return false;
  }

  recordSuccess(providerId: string, latencyMs = 0, nowMs = Date.now()): void {
    const entry = this.getOrCreate(providerId);
    entry.state = "closed";
    entry.consecutiveFailures = 0;
    entry.openUntilMs = null;
    entry.lastSuccessAtMs = nowMs;
    entry.totalRequests += 1;
    if (Number.isFinite(latencyMs) && latencyMs >= 0) {
      entry.latencySamplesMs.push(Math.round(latencyMs));
      if (entry.latencySamplesMs.length > 50) {
        entry.latencySamplesMs.shift();
      }
    }
  }

  recordFailure(providerId: string, nowMs = Date.now()): void {
    const entry = this.getOrCreate(providerId);
    entry.consecutiveFailures += 1;
    entry.lastFailureAtMs = nowMs;
    entry.totalRequests += 1;
    entry.totalFailures += 1;
    if (
      entry.state === "half_open" ||
      entry.consecutiveFailures >= this.failureThreshold
    ) {
      entry.state = "open";
      entry.openUntilMs = nowMs + this.cooldownMs;
    }
  }

  getSnapshot(providerId: string, nowMs = Date.now()): ProviderHealthSnapshot {
    const key = providerId.trim().toLowerCase();
    const entry = this.getOrCreate(key);
    let state = entry.state;
    if (state === "open" && entry.openUntilMs !== null && nowMs >= entry.openUntilMs) {
      state = "half_open";
    }
    const avg =
      entry.latencySamplesMs.length > 0
        ? Math.round(
            entry.latencySamplesMs.reduce((a, b) => a + b, 0) /
              entry.latencySamplesMs.length
          )
        : 0;
    return {
      providerId: key,
      circuitState: state,
      consecutiveFailures: entry.consecutiveFailures,
      lastFailureAt: entry.lastFailureAtMs
        ? new Date(entry.lastFailureAtMs).toISOString()
        : null,
      lastSuccessAt: entry.lastSuccessAtMs
        ? new Date(entry.lastSuccessAtMs).toISOString()
        : null,
      openUntil:
        state === "open" && entry.openUntilMs
          ? new Date(entry.openUntilMs).toISOString()
          : null,
      totalRequests: entry.totalRequests,
      totalFailures: entry.totalFailures,
      averageLatencyMs: avg,
    };
  }

  getAllSnapshots(nowMs = Date.now()): ProviderHealthSnapshot[] {
    return Array.from(this.entries.keys())
      .sort()
      .map((id) => this.getSnapshot(id, nowMs));
  }

  resetForTests(): void {
    this.entries.clear();
  }
}

export const sharedProviderCircuitBreaker = new ProviderCircuitBreakerRegistry({
  failureThreshold: 3,
  cooldownMs: 30_000,
});

export function selectAvailableFallbackProviders(params: {
  requestedOrder: string[];
  enabledProviders: string[];
  breaker?: ProviderCircuitBreakerRegistry;
  nowMs?: number;
}): string[] {
  const breaker = params.breaker || sharedProviderCircuitBreaker;
  const enabledSet = new Set(params.enabledProviders.map((p) => p.toLowerCase()));
  const seen = new Set<string>();
  const healthy: string[] = [];

  for (const raw of params.requestedOrder) {
    const id = raw.trim().toLowerCase();
    if (!id || seen.has(id) || !enabledSet.has(id)) continue;
    seen.add(id);
    if (breaker.canExecute(id, params.nowMs)) {
      healthy.push(id);
    }
  }
  return healthy;
}

export async function executeWithRetry<T>(params: {
  fn: (attempt: number) => Promise<T>;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  getRetryAfterMs?: (err: unknown) => number | undefined;
  signal?: AbortSignal;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<T> {
  const maxRetries = Math.max(0, Math.min(5, params.maxRetries ?? 2));
  const baseDelayMs = Math.max(0, params.baseDelayMs ?? 150);
  const maxDelayMs = Math.max(baseDelayMs, params.maxDelayMs ?? 3_000);
  const sleep =
    params.sleepFn ||
    ((ms: number) =>
      new Promise<void>((resolve, reject) => {
        if (params.signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        const t = setTimeout(resolve, ms);
        params.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true }
        );
      }));

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (params.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    try {
      return await params.fn(attempt);
    } catch (err) {
      lastErr = err;
      const canRetry =
        attempt < maxRetries &&
        (params.shouldRetry ? params.shouldRetry(err, attempt) : true);
      if (!canRetry) {
        throw err;
      }
      const explicitMs = params.getRetryAfterMs?.(err);
      const backoffMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
      const delayMs = explicitMs !== undefined ? Math.min(maxDelayMs, explicitMs) : backoffMs;
      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }
  }
  throw lastErr;
}

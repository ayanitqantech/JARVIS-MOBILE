import type {
  QuotaAvailability,
  QuotaSlotId,
  QuotaSlotState,
} from "../types/jarvis";
import { readAccountJson, writeAccountJson } from "./localAccountStore";
import { sanitizeSecretString } from "./secureKeyStorage";

const ALL_QUOTA_SLOTS: QuotaSlotId[] = [
  "groq",
  "openai",
  "gemini",
  "gemini_image_primary",
  "gemini_image_fallback_1",
  "gemini_image_fallback_2",
  "cloudflare_image",
  "voice_gemini",
  "voice_elevenlabs",
  "voice_openai",
  "voice_device",
];

function createEmptySlotState(slotId: QuotaSlotId): QuotaSlotState {
  return {
    slotId,
    requestCount: 0,
    successCount: 0,
    failureCount: 0,
    rateLimitCount: 0,
    lastUsedAtMs: null,
    lastSuccessAtMs: null,
    lastErrorAtMs: null,
    lastErrorMessage: null,
    lastErrorType: null,
    cooldownUntilMs: null,
    needsAttention: false,
    rateLimitHeaders: null,
    availability: "ready",
  };
}

function loadQuotaMap(uid: string): Record<string, QuotaSlotState> {
  return readAccountJson<Record<string, QuotaSlotState>>(uid, "quota_states", {});
}

function saveQuotaMap(uid: string, map: Record<string, QuotaSlotState>): void {
  writeAccountJson(uid, "quota_states", map);
}

export function computeSlotAvailability(
  state: QuotaSlotState,
  options?: { hasApiKey?: boolean; enabled?: boolean; nowMs?: number }
): QuotaAvailability {
  if (options?.enabled === false) return "disabled";
  if (options?.hasApiKey === false) return "missing_key";
  if (state.needsAttention) return "auth_required";
  const now = options?.nowMs ?? Date.now();
  if (state.cooldownUntilMs && state.cooldownUntilMs > now) {
    return "cooldown";
  }
  return "ready";
}

export function getQuotaSlotState(
  uid: string,
  slotId: QuotaSlotId,
  options?: { hasApiKey?: boolean; enabled?: boolean }
): QuotaSlotState {
  const map = loadQuotaMap(uid);
  const base = map[slotId]
    ? { ...createEmptySlotState(slotId), ...map[slotId] }
    : createEmptySlotState(slotId);
  const now = Date.now();
  if (base.cooldownUntilMs && base.cooldownUntilMs <= now) {
    base.cooldownUntilMs = null;
  }
  base.availability = computeSlotAvailability(base, { ...options, nowMs: now });
  return base;
}

export function getAllQuotaStates(uid: string): QuotaSlotState[] {
  return ALL_QUOTA_SLOTS.map((slotId) => getQuotaSlotState(uid, slotId));
}

export function parseRetryAfterMs(retryAfterRaw: string | null | undefined): number | null {
  if (!retryAfterRaw) return null;
  const trimmed = retryAfterRaw.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.max(Math.round(seconds * 1000), 1000), 15 * 60 * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    return diff > 0 ? Math.min(diff, 15 * 60 * 1000) : 1000;
  }
  return null;
}

export function extractDocumentedRateLimitHeaders(
  headers?: Headers | Record<string, string> | null
): Record<string, string> | null {
  if (!headers) return null;
  const captured: Record<string, string> = {};
  const interesting = [
    "retry-after",
    "x-ratelimit-limit-requests",
    "x-ratelimit-remaining-requests",
    "x-ratelimit-reset-requests",
    "x-ratelimit-limit-tokens",
    "x-ratelimit-remaining-tokens",
    "x-ratelimit-reset-tokens",
  ];
  for (const key of interesting) {
    const val =
      headers instanceof Headers
        ? headers.get(key)
        : headers[key] ?? headers[key.toLowerCase()];
    if (val && val.trim()) {
      captured[key] = val.trim().slice(0, 64);
    }
  }
  return Object.keys(captured).length > 0 ? captured : null;
}

export function recordSlotSuccess(
  uid: string,
  slotId: QuotaSlotId,
  rateLimitHeaders?: Record<string, string> | null
): QuotaSlotState {
  const map = loadQuotaMap(uid);
  const current = map[slotId]
    ? { ...createEmptySlotState(slotId), ...map[slotId] }
    : createEmptySlotState(slotId);
  const now = Date.now();
  const next: QuotaSlotState = {
    ...current,
    requestCount: current.requestCount + 1,
    successCount: current.successCount + 1,
    lastUsedAtMs: now,
    lastSuccessAtMs: now,
    lastErrorMessage: null,
    lastErrorType: null,
    cooldownUntilMs: null,
    needsAttention: false,
    rateLimitHeaders: rateLimitHeaders ?? current.rateLimitHeaders,
    availability: "ready",
  };
  map[slotId] = next;
  saveQuotaMap(uid, map);
  return next;
}

export function recordSlotFailure(
  uid: string,
  slotId: QuotaSlotId,
  params: {
    errorType: "auth" | "quota" | "model" | "network" | "unsupported" | "other";
    message: string;
    retryAfterHeader?: string | null;
    rateLimitHeaders?: Record<string, string> | null;
  }
): QuotaSlotState {
  const map = loadQuotaMap(uid);
  const current = map[slotId]
    ? { ...createEmptySlotState(slotId), ...map[slotId] }
    : createEmptySlotState(slotId);
  const now = Date.now();

  let cooldownUntilMs = current.cooldownUntilMs;
  let needsAttention = current.needsAttention;
  let rateLimitCount = current.rateLimitCount;

  if (params.errorType === "quota") {
    rateLimitCount += 1;
    const retryMs =
      parseRetryAfterMs(params.retryAfterHeader) ??
      Math.min(30_000 * Math.pow(2, Math.min(rateLimitCount - 1, 3)), 5 * 60_000);
    cooldownUntilMs = now + retryMs;
  } else if (params.errorType === "auth") {
    needsAttention = true;
    cooldownUntilMs = null;
  }
  // Note: "model" errors (404 / model_not_found) do NOT trigger cooldown or count as quota errors.

  const next: QuotaSlotState = {
    ...current,
    requestCount: current.requestCount + 1,
    failureCount: current.failureCount + 1,
    rateLimitCount,
    lastUsedAtMs: now,
    lastErrorAtMs: now,
    lastErrorMessage: sanitizeSecretString(params.message),
    lastErrorType: params.errorType,
    cooldownUntilMs,
    needsAttention,
    rateLimitHeaders: params.rateLimitHeaders ?? current.rateLimitHeaders,
    availability: "ready",
  };
  next.availability = computeSlotAvailability(next, { nowMs: now });
  map[slotId] = next;
  saveQuotaMap(uid, map);
  return next;
}

export function resetSlotAttention(uid: string, slotId: QuotaSlotId): QuotaSlotState {
  const map = loadQuotaMap(uid);
  const current = map[slotId]
    ? { ...createEmptySlotState(slotId), ...map[slotId] }
    : createEmptySlotState(slotId);
  const next: QuotaSlotState = {
    ...current,
    needsAttention: false,
    cooldownUntilMs: null,
    lastErrorMessage: null,
    lastErrorType: null,
    availability: "ready",
  };
  map[slotId] = next;
  saveQuotaMap(uid, map);
  return next;
}

export function isSlotInCooldown(uid: string, slotId: QuotaSlotId): boolean {
  const state = getQuotaSlotState(uid, slotId);
  return state.availability === "cooldown";
}

export function isSlotAuthBlocked(uid: string, slotId: QuotaSlotId): boolean {
  const state = getQuotaSlotState(uid, slotId);
  return state.availability === "auth_required";
}

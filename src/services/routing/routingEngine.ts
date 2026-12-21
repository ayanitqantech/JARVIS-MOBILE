import type { BuiltInProviderId, UniversalProviderInstance } from "../../types/jarvis";
import { sanitizeSecretString } from "../secureKeyStorage";
import { isGatewayProviderType } from "../providers/officialKeyLinks";
import { ProviderRequestError } from "../providers/types";

export type CircuitState = "closed" | "open" | "half_open";

export type FailureCategory =
  | "invalid_credentials" // 401 — stop retrying this credential immediately
  | "forbidden" // 403 — permission/access restriction
  | "rate_limited" // 429 — respect Retry-After, temporary cooldown
  | "bad_request" // 400 — request/model mismatch; do NOT blindly retry
  | "model_unavailable" // 404 model not found
  | "server_error" // 500–599 — eligible for gateway/provider failover
  | "timeout" // Abort/timeout — bounded retry/failover
  | "network" // Offline/DNS/fetch failure — eligible for failover
  | "cancelled" // User pressed Stop
  | "other";

export interface TargetHealthSnapshot {
  targetId: string;
  label: string;
  category: "gateway" | "direct_provider";
  state: CircuitState;
  consecutiveFailures: number;
  openUntilMs: number | null;
  retryAfterUntilMs: number | null;
  successCount: number;
  failureCount: number;
  avgLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastStatus: "ok" | "error" | "rate_limited" | "invalid_key" | "idle";
  lastErrorCategory: FailureCategory | null;
  lastErrorMessage: string | null;
  lastUpdatedAtMs: number;
}

export interface DiagnosticEvent {
  id: string;
  timestampMs: number;
  targetId: string;
  targetLabel: string;
  modelId: string;
  capability: string;
  outcome: "success" | "fallback" | "error" | "circuit_open" | "partial_stream_stop";
  latencyMs: number;
  statusCode?: number;
  errorCategory?: FailureCategory;
  message: string;
}

export interface RoutingPreferences {
  defaultGatewayId: string | null;
  gatewayPriorityOrder: string[];
  directProviderFallbackOrder: string[];
  autoFailoverEnabled: boolean;
  groqAutoFallbackEnabled: boolean;
  connectTimeoutMs: number;
}

export const DEFAULT_ROUTING_PREFERENCES: RoutingPreferences = {
  defaultGatewayId: "openrouter",
  gatewayPriorityOrder: ["openrouter", "kilo_gateway", "omniroute"],
  directProviderFallbackOrder: [
    "groq",
    "gemini",
    "openai",
    "anthropic",
    "deepseek",
    "xai",
  ],
  autoFailoverEnabled: true,
  groqAutoFallbackEnabled: true,
  connectTimeoutMs: 18_000,
};

const CIRCUIT_FAILURE_THRESHOLD = 2;
const CIRCUIT_BASE_OPEN_MS = 30_000;
const CIRCUIT_MAX_OPEN_MS = 5 * 60_000;
const MAX_DIAGNOSTIC_EVENTS = 60;

const healthByUid = new Map<string, Map<string, TargetHealthSnapshot>>();
const eventsByUid = new Map<string, DiagnosticEvent[]>();

function getUidHealthMap(uid: string): Map<string, TargetHealthSnapshot> {
  let map = healthByUid.get(uid);
  if (!map) {
    map = new Map<string, TargetHealthSnapshot>();
    healthByUid.set(uid, map);
  }
  return map;
}

export function parseRetryAfterMs(header?: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(Math.round(seconds * 1000), 10 * 60_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? Math.min(delta, 10 * 60_000) : null;
  }
  return null;
}

export function classifyRoutingFailure(err: unknown): {
  category: FailureCategory;
  statusCode?: number;
  shouldRotateKey: boolean;
  shouldFailoverTarget: boolean;
  retryAfterMs: number | null;
  message: string;
} {
  if (
    (err instanceof DOMException || err instanceof Error) &&
    err.name === "AbortError"
  ) {
    return {
      category: "cancelled",
      shouldRotateKey: false,
      shouldFailoverTarget: false,
      retryAfterMs: null,
      message: "Request cancelled.",
    };
  }

  const typed = err instanceof ProviderRequestError ? err : null;
  const status = typed?.statusCode;
  const rawMessage =
    err instanceof Error ? err.message : String(err || "Unknown error");
  const cleanMessage = sanitizeSecretString(rawMessage);
  const retryAfterMs = parseRetryAfterMs(typed?.retryAfterHeader);

  if (status === 401) {
    return {
      category: "invalid_credentials",
      statusCode: 401,
      shouldRotateKey: true,
      shouldFailoverTarget: true,
      retryAfterMs: null,
      message: cleanMessage || "Invalid API key (HTTP 401). Check your credential.",
    };
  }

  if (status === 403) {
    return {
      category: "forbidden",
      statusCode: 403,
      shouldRotateKey: false,
      shouldFailoverTarget: true,
      retryAfterMs: null,
      message: cleanMessage || "Access denied (HTTP 403). Check permissions or billing.",
    };
  }

  if (status === 429 || status === 402 || typed?.errorType === "quota") {
    return {
      category: "rate_limited",
      statusCode: status || 429,
      shouldRotateKey: true,
      shouldFailoverTarget: true,
      retryAfterMs: retryAfterMs ?? 45_000,
      message: cleanMessage || "Rate limit or quota reached.",
    };
  }

  if (status === 400 || typed?.errorType === "unsupported") {
    return {
      category: "bad_request",
      statusCode: status || 400,
      shouldRotateKey: false,
      shouldFailoverTarget: false,
      retryAfterMs: null,
      message: cleanMessage || "Request is incompatible with this model or endpoint.",
    };
  }

  if (status === 404 || typed?.errorType === "model") {
    return {
      category: "model_unavailable",
      statusCode: status || 404,
      shouldRotateKey: false,
      shouldFailoverTarget: true,
      retryAfterMs: null,
      message: cleanMessage || "Selected model is unavailable on this provider.",
    };
  }

  if (typeof status === "number" && status >= 500 && status <= 599) {
    return {
      category: "server_error",
      statusCode: status,
      shouldRotateKey: false,
      shouldFailoverTarget: true,
      retryAfterMs,
      message: cleanMessage || `Upstream server error (HTTP ${status}).`,
    };
  }

  if (status === 408 || /timed?\s*out/i.test(cleanMessage)) {
    return {
      category: "timeout",
      statusCode: status || 408,
      shouldRotateKey: false,
      shouldFailoverTarget: true,
      retryAfterMs: null,
      message: cleanMessage || "Connection timed out.",
    };
  }

  if (typed?.errorType === "network" || /network|failed to fetch|econn/i.test(cleanMessage)) {
    return {
      category: "network",
      statusCode: status,
      shouldRotateKey: false,
      shouldFailoverTarget: true,
      retryAfterMs: null,
      message: cleanMessage || "Network connection error.",
    };
  }

  return {
    category: "other",
    statusCode: status,
    shouldRotateKey: false,
    shouldFailoverTarget: false,
    retryAfterMs: null,
    message: cleanMessage || "Unexpected provider error.",
  };
}

export function isTargetEligibleNow(
  uid: string,
  targetId: string,
  nowMs = Date.now()
): { eligible: boolean; state: CircuitState; reason?: string } {
  const snap = getUidHealthMap(uid).get(targetId);
  if (!snap) {
    return { eligible: true, state: "closed" };
  }

  if (snap.retryAfterUntilMs && nowMs < snap.retryAfterUntilMs) {
    const secs = Math.max(1, Math.ceil((snap.retryAfterUntilMs - nowMs) / 1000));
    return {
      eligible: false,
      state: "open",
      reason: `Rate-limit cooldown (${secs}s remaining)`,
    };
  }

  if (snap.state === "open" && snap.openUntilMs) {
    if (nowMs < snap.openUntilMs) {
      const secs = Math.max(1, Math.ceil((snap.openUntilMs - nowMs) / 1000));
      return {
        eligible: false,
        state: "open",
        reason: `Circuit breaker open (${secs}s until probe)`,
      };
    }
    snap.state = "half_open";
    return { eligible: true, state: "half_open" };
  }

  return { eligible: true, state: snap.state };
}

export function recordTargetSuccess(params: {
  uid: string;
  targetId: string;
  label: string;
  category: "gateway" | "direct_provider";
  latencyMs: number;
}): void {
  const map = getUidHealthMap(params.uid);
  const existing = map.get(params.targetId);
  const nextSuccess = (existing?.successCount || 0) + 1;
  const prevAvg = existing?.avgLatencyMs ?? params.latencyMs;
  const avgLatencyMs = Math.round(prevAvg * 0.7 + params.latencyMs * 0.3);

  map.set(params.targetId, {
    targetId: params.targetId,
    label: params.label,
    category: params.category,
    state: "closed",
    consecutiveFailures: 0,
    openUntilMs: null,
    retryAfterUntilMs: null,
    successCount: nextSuccess,
    failureCount: existing?.failureCount || 0,
    avgLatencyMs,
    lastLatencyMs: params.latencyMs,
    lastStatus: "ok",
    lastErrorCategory: null,
    lastErrorMessage: null,
    lastUpdatedAtMs: Date.now(),
  });
}

export function recordTargetFailure(params: {
  uid: string;
  targetId: string;
  label: string;
  category: "gateway" | "direct_provider";
  failure: ReturnType<typeof classifyRoutingFailure>;
  latencyMs?: number;
}): void {
  if (params.failure.category === "cancelled") return;
  const map = getUidHealthMap(params.uid);
  const existing = map.get(params.targetId);
  const now = Date.now();
  const consecutiveFailures = (existing?.consecutiveFailures || 0) + 1;

  let nextState: CircuitState = existing?.state || "closed";
  let openUntilMs: number | null = existing?.openUntilMs || null;
  let retryAfterUntilMs: number | null = existing?.retryAfterUntilMs || null;

  if (params.failure.category === "rate_limited") {
    retryAfterUntilMs = now + (params.failure.retryAfterMs ?? 45_000);
  } else if (
    params.failure.category === "server_error" ||
    params.failure.category === "timeout" ||
    params.failure.category === "network"
  ) {
    if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      nextState = "open";
      const exponent = Math.min(consecutiveFailures - CIRCUIT_FAILURE_THRESHOLD, 4);
      const openDuration = Math.min(
        CIRCUIT_BASE_OPEN_MS * Math.pow(2, exponent),
        CIRCUIT_MAX_OPEN_MS
      );
      openUntilMs = now + openDuration;
    }
  }

  map.set(params.targetId, {
    targetId: params.targetId,
    label: params.label,
    category: params.category,
    state: nextState,
    consecutiveFailures,
    openUntilMs,
    retryAfterUntilMs,
    successCount: existing?.successCount || 0,
    failureCount: (existing?.failureCount || 0) + 1,
    avgLatencyMs: existing?.avgLatencyMs ?? null,
    lastLatencyMs: params.latencyMs ?? existing?.lastLatencyMs ?? null,
    lastStatus:
      params.failure.category === "invalid_credentials"
        ? "invalid_key"
        : params.failure.category === "rate_limited"
          ? "rate_limited"
          : "error",
    lastErrorCategory: params.failure.category,
    lastErrorMessage: params.failure.message,
    lastUpdatedAtMs: now,
  });
}

export function resetTargetCircuit(uid: string, targetId?: string): void {
  const map = getUidHealthMap(uid);
  if (targetId) {
    map.delete(targetId);
  } else {
    map.clear();
  }
}

export function recordDiagnosticEvent(
  uid: string,
  event: Omit<DiagnosticEvent, "id" | "timestampMs">
): void {
  const existing = eventsByUid.get(uid) || [];
  const next: DiagnosticEvent = {
    ...event,
    id: `diag_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestampMs: Date.now(),
    message: sanitizeSecretString(event.message),
  };
  eventsByUid.set(uid, [next, ...existing].slice(0, MAX_DIAGNOSTIC_EVENTS));
}

export function getDiagnosticEvents(uid: string): DiagnosticEvent[] {
  return eventsByUid.get(uid) || [];
}

export function clearDiagnosticEvents(uid: string): void {
  eventsByUid.delete(uid);
}

export function getTargetHealthSnapshots(uid: string): TargetHealthSnapshot[] {
  return Array.from(getUidHealthMap(uid).values()).sort(
    (a, b) => b.lastUpdatedAtMs - a.lastUpdatedAtMs
  );
}

/**
 * Computes ordered failover candidates:
 * 1. Explicit primary instance (if enabled & requested)
 * 2. Enabled Gateways ordered by user priority (default gateway first)
 * 3. Enabled Direct Providers ordered by user fallback priority (Groq auto-fallback aware)
 */
export function buildOrderedRoutingCandidates(params: {
  uid: string;
  instances: UniversalProviderInstance[];
  primaryInstanceId?: string;
  prefs: RoutingPreferences;
  filterEligible: (inst: UniversalProviderInstance) => boolean;
}): UniversalProviderInstance[] {
  const { uid, instances, primaryInstanceId, prefs, filterEligible } = params;
  const enabled = instances.filter((i) => i.enabled && filterEligible(i));
  const byId = new Map(enabled.map((i) => [i.instanceId, i]));

  const ordered: UniversalProviderInstance[] = [];
  const seen = new Set<string>();

  const pushIfValid = (inst?: UniversalProviderInstance) => {
    if (!inst || seen.has(inst.instanceId)) return;
    seen.add(inst.instanceId);
    ordered.push(inst);
  };

  if (primaryInstanceId) {
    pushIfValid(byId.get(primaryInstanceId));
  }

  if (prefs.defaultGatewayId) {
    pushIfValid(byId.get(prefs.defaultGatewayId));
  }

  for (const id of prefs.gatewayPriorityOrder) {
    pushIfValid(byId.get(id));
  }

  // Remaining enabled gateways
  for (const inst of enabled) {
    if (isGatewayProviderType(inst.providerType as BuiltInProviderId)) {
      pushIfValid(inst);
    }
  }

  // Direct provider fallback list
  for (const id of prefs.directProviderFallbackOrder) {
    if (id === "groq" && !prefs.groqAutoFallbackEnabled) continue;
    pushIfValid(byId.get(id));
  }

  // Any remaining enabled direct providers
  for (const inst of enabled) {
    if (inst.providerType === "groq" && !prefs.groqAutoFallbackEnabled) continue;
    pushIfValid(inst);
  }

  // Partition healthy/half-open ahead of currently tripped circuit breakers
  const now = Date.now();
  const ready: UniversalProviderInstance[] = [];
  const cooling: UniversalProviderInstance[] = [];
  for (const inst of ordered) {
    const check = isTargetEligibleNow(uid, inst.instanceId, now);
    if (check.eligible) {
      ready.push(inst);
    } else {
      cooling.push(inst);
    }
  }

  // Keep primary if it's the only option; otherwise prefer ready candidates
  return ready.length > 0 ? ready : cooling.slice(0, 1);
}

/**
 * Wraps an `onStreamText` callback to detect whether any partial text chunk
 * has already been delivered to the UI so failover NEVER silently restarts
 * a stream and duplicates content.
 */
export function createSafeStreamGuard(
  onStreamText?: (accumulatedText: string, deltaText: string) => void
): {
  hasEmittedAnyChunk: () => boolean;
  getEmittedText: () => string;
  wrappedCallback: ((accumulatedText: string, deltaText: string) => void) | undefined;
} {
  let emitted = false;
  let lastAccumulated = "";

  return {
    hasEmittedAnyChunk: () => emitted,
    getEmittedText: () => lastAccumulated,
    wrappedCallback: onStreamText
      ? (accumulated: string, delta: string) => {
          if (delta || accumulated) {
            emitted = true;
            lastAccumulated = accumulated;
          }
          onStreamText(accumulated, delta);
        }
      : undefined,
  };
}

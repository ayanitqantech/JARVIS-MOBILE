/**
 * Isolate-safe UTC daily/monthly request quota reservation & accounting helper
 * for the Cloudflare Worker (`jarvis-managed-ai`).
 *
 * Free-tier note: Cloudflare Workers without KV/Durable Objects keep state per
 * isolate instance. This enforces atomic reserve -> commit/release semantics
 * inside each isolate with zero paid bindings; persistent cross-edge enforcement
 * can plug in Cloudflare KV or Durable Objects later without changing callers.
 */

export interface WorkerQuotaBucket {
  dateKey: string;
  monthKey: string;
  dailyResetAt: string;
  monthlyResetAt: string;
}

export function getWorkerUtcBucket(nowMs = Date.now()): WorkerQuotaBucket {
  const d = new Date(nowMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const date = d.getUTCDate();
  return {
    dateKey: `${year}-${String(month + 1).padStart(2, "0")}-${String(date).padStart(2, "0")}`,
    monthKey: `${year}-${String(month + 1).padStart(2, "0")}`,
    dailyResetAt: new Date(Date.UTC(year, month, date + 1, 0, 0, 0, 0)).toISOString(),
    monthlyResetAt: new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0)).toISOString(),
  };
}

interface WorkerInFlightReservation {
  dateKey: string;
  monthKey: string;
}

interface WorkerUserState {
  dateKey: string;
  monthKey: string;
  dailyUsed: number;
  monthlyUsed: number;
  inFlight: Set<WorkerInFlightReservation>;
}

const MAX_TRACKED_USERS = 10_000;
const userStateMap = new Map<string, WorkerUserState>();

export function resetWorkerQuotaTrackerForTests(): void {
  userStateMap.clear();
}

export function getTrackedWorkerUserCountForTests(): number {
  return userStateMap.size;
}

function pruneTrackedUsers(nowMs: number): void {
  if (userStateMap.size < MAX_TRACKED_USERS) return;
  const bucket = getWorkerUtcBucket(nowMs);
  for (const [key, entry] of userStateMap.entries()) {
    if (
      entry.inFlight.size === 0 &&
      (entry.dateKey !== bucket.dateKey || entry.monthKey !== bucket.monthKey)
    ) {
      userStateMap.delete(key);
    }
    if (userStateMap.size < MAX_TRACKED_USERS) return;
  }
  for (const [key, entry] of userStateMap.entries()) {
    if (entry.inFlight.size === 0) {
      userStateMap.delete(key);
    }
    if (userStateMap.size < MAX_TRACKED_USERS) return;
  }
}

function getOrRollover(uid: string, nowMs: number): WorkerUserState {
  const bucket = getWorkerUtcBucket(nowMs);
  let state = userStateMap.get(uid);
  if (!state) {
    pruneTrackedUsers(nowMs);
    state = {
      dateKey: bucket.dateKey,
      monthKey: bucket.monthKey,
      dailyUsed: 0,
      monthlyUsed: 0,
      inFlight: new Set(),
    };
    userStateMap.set(uid, state);
    return state;
  }
  if (state.dateKey !== bucket.dateKey) {
    state.dateKey = bucket.dateKey;
    state.dailyUsed = 0;
  }
  if (state.monthKey !== bucket.monthKey) {
    state.monthKey = bucket.monthKey;
    state.monthlyUsed = 0;
  }
  return state;
}

export function reserveWorkerQuota(params: {
  uid: string;
  dailyLimit: number;
  monthlyLimit: number;
  nowMs?: number;
}):
  | { ok: true; commit: () => void; release: () => void; remainingDaily: number; resetAt: string }
  | { ok: false; scope: "daily" | "monthly"; limit: number; resetAt: string } {
  const nowMs = params.nowMs ?? Date.now();
  const bucket = getWorkerUtcBucket(nowMs);
  const reservedDateKey = bucket.dateKey;
  const reservedMonthKey = bucket.monthKey;
  const state = getOrRollover(params.uid, nowMs);

  let activeDaily = 0;
  let activeMonthly = 0;
  for (const item of state.inFlight) {
    if (item.dateKey === reservedDateKey) activeDaily += 1;
    if (item.monthKey === reservedMonthKey) activeMonthly += 1;
  }

  if (state.dailyUsed + activeDaily >= params.dailyLimit) {
    return { ok: false, scope: "daily", limit: params.dailyLimit, resetAt: bucket.dailyResetAt };
  }
  if (state.monthlyUsed + activeMonthly >= params.monthlyLimit) {
    return { ok: false, scope: "monthly", limit: params.monthlyLimit, resetAt: bucket.monthlyResetAt };
  }

  const reservation: WorkerInFlightReservation = {
    dateKey: reservedDateKey,
    monthKey: reservedMonthKey,
  };
  state.inFlight.add(reservation);
  let settled = false;

  return {
    ok: true,
    remainingDaily: Math.max(0, params.dailyLimit - (state.dailyUsed + activeDaily + 1)),
    resetAt: bucket.dailyResetAt,
    commit: () => {
      if (settled) return;
      settled = true;
      state.inFlight.delete(reservation);
      if (state.dateKey === reservedDateKey) {
        state.dailyUsed += 1;
      }
      if (state.monthKey === reservedMonthKey) {
        state.monthlyUsed += 1;
      }
    },
    release: () => {
      if (settled) return;
      settled = true;
      state.inFlight.delete(reservation);
    },
  };
}

export function generateWorkerRequestId(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `jarvis_w_${hex}`;
}

export interface DistributedQuotaNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): {
    fetch(input: string | Request, init?: RequestInit): Promise<Response>;
  };
}

export type WorkerQuotaReservationHandle =
  | {
      ok: true;
      commit: () => Promise<void>;
      release: () => Promise<void>;
      remainingDaily: number;
      resetAt: string;
      distributed: boolean;
    }
  | {
      ok: false;
      scope: "daily" | "monthly";
      limit: number;
      resetAt: string;
      distributed: boolean;
    };

/**
 * Reserves quota atomically via the SQLite-backed Durable Object when bound
 * (`QUOTA_LEDGER_DO`). Fails closed when unbound unless the caller explicitly
 * opts into non-production isolate-local tracking via
 * `allowIsolateLocalFallback: true`.
 */
export async function reserveWorkerQuotaDistributed(params: {
  uid: string;
  dailyLimit: number;
  monthlyLimit: number;
  nowMs?: number;
  reservationId?: string;
  ledgerNamespace?: DistributedQuotaNamespace;
  allowIsolateLocalFallback?: boolean;
}): Promise<WorkerQuotaReservationHandle> {
  if (!params.ledgerNamespace) {
    if (!params.allowIsolateLocalFallback) {
      throw new Error("Distributed quota ledger binding is unavailable.");
    }
    const local = reserveWorkerQuota(params);
    if (!local.ok) {
      return { ...local, distributed: false };
    }
    return {
      ok: true,
      remainingDaily: local.remainingDaily,
      resetAt: local.resetAt,
      distributed: false,
      commit: async () => local.commit(),
      release: async () => local.release(),
    };
  }

  const stub = params.ledgerNamespace.get(params.ledgerNamespace.idFromName(params.uid));
  const reservationId = params.reservationId || generateWorkerRequestId();
  const res = await stub.fetch("https://quota-ledger.internal/reserve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      reservationId,
      dailyLimit: params.dailyLimit,
      monthlyLimit: params.monthlyLimit,
      nowMs: params.nowMs ?? Date.now(),
    }),
  });
  if (!res.ok && res.status !== 429) {
    // A ledger error is an infrastructure failure, not a quota denial. Fail
    // closed so the request cannot reach upstream without an active reservation.
    throw new Error("Quota ledger reservation failed");
  }
  const payload = (await res.json()) as {
    ok?: boolean;
    reservationId?: string;
    remainingDaily?: number;
    resetAt?: string;
    scope?: "daily" | "monthly";
    limit?: number;
  };
  if (!payload.ok) {
    return {
      ok: false,
      scope: payload.scope === "monthly" ? "monthly" : "daily",
      limit: typeof payload.limit === "number" ? payload.limit : params.dailyLimit,
      resetAt: payload.resetAt || getWorkerUtcBucket(params.nowMs).dailyResetAt,
      distributed: true,
    };
  }

  const id = payload.reservationId || reservationId;
  let settled = false;
  return {
    ok: true,
    remainingDaily: typeof payload.remainingDaily === "number" ? payload.remainingDaily : 0,
    resetAt: payload.resetAt || getWorkerUtcBucket(params.nowMs).dailyResetAt,
    distributed: true,
    commit: async () => {
      if (settled) return;
      const commitRes = await stub.fetch("https://quota-ledger.internal/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reservationId: id }),
      });
      const result = (await commitRes.json().catch(() => ({}))) as {
        ok?: boolean;
        settled?: boolean;
      };
      if (!commitRes.ok || !result.ok || !result.settled) {
        throw new Error("Quota ledger commit failed");
      }
      settled = true;
    },
    release: async () => {
      if (settled) return;
      const releaseRes = await stub.fetch("https://quota-ledger.internal/release", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reservationId: id }),
      });
      const result = (await releaseRes.json().catch(() => ({}))) as {
        ok?: boolean;
        released?: boolean;
      };
      if (!releaseRes.ok || !result.ok || !result.released) {
        throw new Error("Quota ledger release failed");
      }
      settled = true;
    },
  };
}

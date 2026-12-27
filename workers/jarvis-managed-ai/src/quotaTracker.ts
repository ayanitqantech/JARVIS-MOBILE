/**
 * Isolate-safe UTC daily/monthly request & logical search quota reservation
 * helper for the Cloudflare Worker (`jarvis-managed-ai`).
 *
 * Free-tier note: When `QUOTA_LEDGER_DO` is bound, quota state lives in
 * Workers Free SQLite-backed Durable Objects (strongly consistent across edges).
 * Otherwise, this falls back transparently to isolate-local atomic tracking.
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

interface WorkerProviderUsage {
  dateKey: string;
  calls: number;
  successes: number;
  failures: number;
  creditsEst: number;
}

const MAX_TRACKED_USERS = 10_000;
const userStateMap = new Map<string, WorkerUserState>();
const searchUserStateMap = new Map<string, WorkerUserState>();
const searchProviderUsageMap = new Map<string, WorkerProviderUsage>();

export function resetWorkerQuotaTrackerForTests(): void {
  userStateMap.clear();
  searchUserStateMap.clear();
  searchProviderUsageMap.clear();
}

export function getTrackedWorkerUserCountForTests(): number {
  return userStateMap.size;
}

function pruneMap(map: Map<string, WorkerUserState>, nowMs: number): void {
  if (map.size < MAX_TRACKED_USERS) return;
  const bucket = getWorkerUtcBucket(nowMs);
  for (const [key, entry] of map.entries()) {
    if (
      entry.inFlight.size === 0 &&
      (entry.dateKey !== bucket.dateKey || entry.monthKey !== bucket.monthKey)
    ) {
      map.delete(key);
    }
    if (map.size < MAX_TRACKED_USERS) return;
  }
  for (const [key, entry] of map.entries()) {
    if (entry.inFlight.size === 0) {
      map.delete(key);
    }
    if (map.size < MAX_TRACKED_USERS) return;
  }
}

function getOrRollover(
  map: Map<string, WorkerUserState>,
  uid: string,
  nowMs: number
): WorkerUserState {
  const bucket = getWorkerUtcBucket(nowMs);
  let state = map.get(uid);
  if (!state) {
    pruneMap(map, nowMs);
    state = {
      dateKey: bucket.dateKey,
      monthKey: bucket.monthKey,
      dailyUsed: 0,
      monthlyUsed: 0,
      inFlight: new Set(),
    };
    map.set(uid, state);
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

function reserveInMap(
  map: Map<string, WorkerUserState>,
  params: {
    uid: string;
    dailyLimit: number;
    monthlyLimit: number;
    nowMs?: number;
  }
):
  | {
      ok: true;
      commit: () => void;
      release: () => void;
      dailyUsed: number;
      monthlyUsed: number;
      remainingDaily: number;
      resetAt: string;
    }
  | {
      ok: false;
      scope: "daily" | "monthly";
      limit: number;
      dailyLimit: number;
      dailyUsed: number;
      monthlyLimit: number;
      monthlyUsed: number;
      resetAt: string;
    } {
  const nowMs = params.nowMs ?? Date.now();
  const bucket = getWorkerUtcBucket(nowMs);
  const reservedDateKey = bucket.dateKey;
  const reservedMonthKey = bucket.monthKey;
  const state = getOrRollover(map, params.uid, nowMs);

  let activeDaily = 0;
  let activeMonthly = 0;
  for (const item of state.inFlight) {
    if (item.dateKey === reservedDateKey) activeDaily += 1;
    if (item.monthKey === reservedMonthKey) activeMonthly += 1;
  }

  if (state.dailyUsed + activeDaily >= params.dailyLimit) {
    return {
      ok: false,
      scope: "daily",
      limit: params.dailyLimit,
      dailyLimit: params.dailyLimit,
      dailyUsed: state.dailyUsed,
      monthlyLimit: params.monthlyLimit,
      monthlyUsed: state.monthlyUsed,
      resetAt: bucket.dailyResetAt,
    };
  }
  if (state.monthlyUsed + activeMonthly >= params.monthlyLimit) {
    return {
      ok: false,
      scope: "monthly",
      limit: params.monthlyLimit,
      dailyLimit: params.dailyLimit,
      dailyUsed: state.dailyUsed,
      monthlyLimit: params.monthlyLimit,
      monthlyUsed: state.monthlyUsed,
      resetAt: bucket.monthlyResetAt,
    };
  }

  const reservation: WorkerInFlightReservation = {
    dateKey: reservedDateKey,
    monthKey: reservedMonthKey,
  };
  state.inFlight.add(reservation);
  let settled = false;

  return {
    ok: true,
    dailyUsed: state.dailyUsed,
    monthlyUsed: state.monthlyUsed,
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

export function reserveWorkerQuota(params: {
  uid: string;
  dailyLimit: number;
  monthlyLimit: number;
  nowMs?: number;
}) {
  return reserveInMap(userStateMap, params);
}

export function reserveSearchQuotaLocal(params: {
  uid: string;
  dailyLimit: number;
  monthlyLimit: number;
  nowMs?: number;
}) {
  return reserveInMap(searchUserStateMap, params);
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
      dailyLimit: number;
      dailyUsed: number;
      monthlyLimit: number;
      monthlyUsed: number;
      resetAt: string;
      distributed: boolean;
    };

async function reserveDistributed(
  prefix: "" | "search-",
  map: Map<string, WorkerUserState>,
  params: {
    uid: string;
    dailyLimit: number;
    monthlyLimit: number;
    nowMs?: number;
    reservationId?: string;
    ledgerNamespace?: DistributedQuotaNamespace;
  }
): Promise<WorkerQuotaReservationHandle> {
  if (!params.ledgerNamespace) {
    const local = reserveInMap(map, params);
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
  const res = await stub.fetch(`https://quota-ledger.internal/${prefix}reserve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      reservationId,
      dailyLimit: params.dailyLimit,
      monthlyLimit: params.monthlyLimit,
      nowMs: params.nowMs ?? Date.now(),
    }),
  });
  const payload = (await res.json()) as {
    ok?: boolean;
    reservationId?: string;
    remainingDaily?: number;
    resetAt?: string;
    scope?: "daily" | "monthly";
    limit?: number;
    dailyLimit?: number;
    dailyUsed?: number;
    monthlyLimit?: number;
    monthlyUsed?: number;
  };
  if (!payload.ok) {
    const scope = payload.scope === "monthly" ? "monthly" : "daily";
    const bucket = getWorkerUtcBucket(params.nowMs);
    return {
      ok: false,
      scope,
      limit: typeof payload.limit === "number" ? payload.limit : params.dailyLimit,
      dailyLimit: typeof payload.dailyLimit === "number" ? payload.dailyLimit : params.dailyLimit,
      dailyUsed: typeof payload.dailyUsed === "number" ? payload.dailyUsed : 0,
      monthlyLimit: typeof payload.monthlyLimit === "number" ? payload.monthlyLimit : params.monthlyLimit,
      monthlyUsed: typeof payload.monthlyUsed === "number" ? payload.monthlyUsed : 0,
      resetAt:
        payload.resetAt ||
        (scope === "monthly" ? bucket.monthlyResetAt : bucket.dailyResetAt),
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
      settled = true;
      await stub.fetch(`https://quota-ledger.internal/${prefix}commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reservationId: id }),
      });
    },
    release: async () => {
      if (settled) return;
      settled = true;
      await stub.fetch(`https://quota-ledger.internal/${prefix}release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reservationId: id }),
      });
    },
  };
}

export async function reserveWorkerQuotaDistributed(params: {
  uid: string;
  dailyLimit: number;
  monthlyLimit: number;
  nowMs?: number;
  reservationId?: string;
  ledgerNamespace?: DistributedQuotaNamespace;
}): Promise<WorkerQuotaReservationHandle> {
  return reserveDistributed("", userStateMap, params);
}

export async function reserveSearchQuotaDistributed(params: {
  uid: string;
  dailyLimit: number;
  monthlyLimit: number;
  nowMs?: number;
  reservationId?: string;
  ledgerNamespace?: DistributedQuotaNamespace;
}): Promise<WorkerQuotaReservationHandle> {
  return reserveDistributed("search-", searchUserStateMap, params);
}

export async function getSearchQuotaUsageDistributed(params: {
  uid: string;
  nowMs?: number;
  ledgerNamespace?: DistributedQuotaNamespace;
}): Promise<{
  dailyUsed: number;
  monthlyUsed: number;
  dailyResetAt: string;
  monthlyResetAt: string;
  distributed: boolean;
}> {
  const nowMs = params.nowMs ?? Date.now();
  const bucket = getWorkerUtcBucket(nowMs);
  if (!params.ledgerNamespace) {
    const state = getOrRollover(searchUserStateMap, params.uid, nowMs);
    return {
      dailyUsed: state.dailyUsed,
      monthlyUsed: state.monthlyUsed,
      dailyResetAt: bucket.dailyResetAt,
      monthlyResetAt: bucket.monthlyResetAt,
      distributed: false,
    };
  }
  const stub = params.ledgerNamespace.get(params.ledgerNamespace.idFromName(params.uid));
  const res = await stub.fetch("https://quota-ledger.internal/search-usage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nowMs }),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    dailyUsed?: number;
    monthlyUsed?: number;
    dailyResetAt?: string;
    monthlyResetAt?: string;
  };
  return {
    dailyUsed: Number(payload.dailyUsed ?? 0),
    monthlyUsed: Number(payload.monthlyUsed ?? 0),
    dailyResetAt: payload.dailyResetAt || bucket.dailyResetAt,
    monthlyResetAt: payload.monthlyResetAt || bucket.monthlyResetAt,
    distributed: true,
  };
}

export async function recordSearchProviderUsageDistributed(params: {
  uid: string;
  providerId: string;
  ok: boolean;
  creditsEst?: number;
  nowMs?: number;
  ledgerNamespace?: DistributedQuotaNamespace;
}): Promise<void> {
  const nowMs = params.nowMs ?? Date.now();
  const bucket = getWorkerUtcBucket(nowMs);
  if (!params.ledgerNamespace) {
    const key = `${bucket.dateKey}:${params.providerId}`;
    const existing = searchProviderUsageMap.get(key) || {
      dateKey: bucket.dateKey,
      calls: 0,
      successes: 0,
      failures: 0,
      creditsEst: 0,
    };
    existing.calls += 1;
    if (params.ok) existing.successes += 1;
    else existing.failures += 1;
    existing.creditsEst += Math.max(0, Math.floor(params.creditsEst ?? 0));
    searchProviderUsageMap.set(key, existing);
    return;
  }
  const stub = params.ledgerNamespace.get(params.ledgerNamespace.idFromName(params.uid));
  await stub.fetch("https://quota-ledger.internal/search-provider-usage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      providerId: params.providerId,
      ok: params.ok,
      creditsEst: params.creditsEst ?? 0,
      nowMs,
    }),
  });
}

export function getSearchProviderUsageForTests(
  providerId: string,
  nowMs = Date.now()
): { calls: number; successes: number; failures: number; creditsEst: number } {
  const bucket = getWorkerUtcBucket(nowMs);
  const entry = searchProviderUsageMap.get(`${bucket.dateKey}:${providerId}`);
  return {
    calls: entry?.calls ?? 0,
    successes: entry?.successes ?? 0,
    failures: entry?.failures ?? 0,
    creditsEst: entry?.creditsEst ?? 0,
  };
}

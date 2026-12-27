/**
 * Client helper for trusted backend search quota enforcement & usage visibility
 * (`GET /search/usage` and `POST /search` on Cloudflare Worker `jarvis-managed-ai`).
 *
 * Security invariants:
 * - Client never sends authoritative counters, plans, or limits.
 * - Attaches Firebase ID token as Bearer header.
 * - Caches display snapshot per UID strictly for UI rendering — enforcement
 *   always happens on the backend.
 */

import { getManagedWorkerUrl } from "../managed/managedConfig";
import type { NormalizedSearchItem, SearchSourceKind } from "../agents/searchProviders/types";
import {
  DEFAULT_SEARCH_PLANS,
  computeNextUtcResets,
  isSearchQuotaExceededPayload,
  type SearchPlanId,
  type SearchQuotaExceededPayload,
  type SearchUsageSnapshot,
} from "./searchPlanConfig";

const cachedUsageByUid = new Map<string, SearchUsageSnapshot>();

export function getCachedSearchUsage(uid: string): SearchUsageSnapshot | null {
  return cachedUsageByUid.get(uid) || null;
}

export function clearCachedSearchUsage(uid: string): void {
  cachedUsageByUid.delete(uid);
}

export function buildDefaultFreeUsageSnapshot(): SearchUsageSnapshot {
  const plan = DEFAULT_SEARCH_PLANS.free;
  const resets = computeNextUtcResets();
  return {
    planId: plan.id,
    planLabel: plan.label,
    dailyLimit: plan.dailyLimit,
    dailyUsed: 0,
    dailyRemaining: plan.dailyLimit,
    monthlyLimit: plan.monthlyLimit,
    monthlyUsed: 0,
    monthlyRemaining: plan.monthlyLimit,
    dailyResetAt: resets.dailyResetAt,
    monthlyResetAt: resets.monthlyResetAt,
    distributed: false,
    allowedProviders: plan.allowedProviders,
    fetchedAtMs: 0,
  };
}

function normalizeUsageSnapshot(raw: unknown): SearchUsageSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const planId: SearchPlanId =
    o.planId === "pro" || o.planId === "premium" || o.planId === "custom" || o.planId === "free"
      ? o.planId
      : "free";
  const defaultPlan = DEFAULT_SEARCH_PLANS[planId];
  const dailyLimit =
    typeof o.dailyLimit === "number" && Number.isFinite(o.dailyLimit)
      ? Math.max(0, Math.floor(o.dailyLimit))
      : defaultPlan.dailyLimit;
  const dailyUsed =
    typeof o.dailyUsed === "number" && Number.isFinite(o.dailyUsed)
      ? Math.max(0, Math.floor(o.dailyUsed))
      : 0;
  const monthlyLimit =
    typeof o.monthlyLimit === "number" && Number.isFinite(o.monthlyLimit)
      ? Math.max(0, Math.floor(o.monthlyLimit))
      : defaultPlan.monthlyLimit;
  const monthlyUsed =
    typeof o.monthlyUsed === "number" && Number.isFinite(o.monthlyUsed)
      ? Math.max(0, Math.floor(o.monthlyUsed))
      : 0;
  const resets = computeNextUtcResets();
  return {
    planId,
    planLabel:
      typeof o.planLabel === "string" && o.planLabel.trim()
        ? o.planLabel.trim()
        : defaultPlan.label,
    dailyLimit,
    dailyUsed,
    dailyRemaining: Math.max(0, dailyLimit - dailyUsed),
    monthlyLimit,
    monthlyUsed,
    monthlyRemaining: Math.max(0, monthlyLimit - monthlyUsed),
    dailyResetAt:
      typeof o.dailyResetAt === "string" ? o.dailyResetAt : resets.dailyResetAt,
    monthlyResetAt:
      typeof o.monthlyResetAt === "string" ? o.monthlyResetAt : resets.monthlyResetAt,
    distributed: Boolean(o.distributed),
    allowedProviders: Array.isArray(o.allowedProviders)
      ? o.allowedProviders.filter((p): p is string => typeof p === "string")
      : defaultPlan.allowedProviders,
    fetchedAtMs: Date.now(),
  };
}

export async function fetchBackendSearchUsage(params: {
  uid: string;
  idToken: string;
  workerUrl?: string;
  fetcher?: typeof fetch;
}): Promise<{ ok: true; usage: SearchUsageSnapshot } | { ok: false; error: string }> {
  const baseUrl = (params.workerUrl || getManagedWorkerUrl() || "").trim().replace(/\/+$/, "");
  if (!baseUrl) {
    return { ok: false, error: "Managed search backend URL is not configured." };
  }
  const token = (params.idToken || "").trim();
  if (!token) {
    return { ok: false, error: "Authentication token required to check search usage." };
  }
  const fetcher = params.fetcher ?? globalThis.fetch;
  try {
    const res = await fetcher(`${baseUrl}/search/usage`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        error: `Unable to load search usage (HTTP ${res.status}).`,
      };
    }
    const snapshot = normalizeUsageSnapshot(json);
    if (!snapshot) {
      return { ok: false, error: "Malformed search usage response." };
    }
    cachedUsageByUid.set(params.uid, snapshot);
    return { ok: true, usage: snapshot };
  } catch {
    return { ok: false, error: "Network error while checking search usage." };
  }
}

export type BackendSearchCallResult =
  | {
      readonly ok: true;
      readonly items: readonly NormalizedSearchItem[];
      readonly coverage: string;
      readonly providersQueried: readonly string[];
      readonly providersSucceeded: readonly string[];
      readonly providersFailed: readonly { providerId: string; code: string; message: string }[];
      readonly quota: SearchUsageSnapshot | null;
    }
  | {
      readonly ok: false;
      readonly code: "SEARCH_QUOTA_EXCEEDED";
      readonly quotaExceeded: SearchQuotaExceededPayload;
    }
  | {
      readonly ok: false;
      readonly code: "AUTH_ERROR" | "RATE_LIMITED" | "NETWORK_ERROR" | "UNAVAILABLE";
      readonly message: string;
      readonly statusCode?: number;
    };

export async function callBackendManagedSearch(params: {
  uid: string;
  idToken: string;
  query: string;
  limit?: number;
  language?: string;
  sources?: readonly SearchSourceKind[];
  freshness?: "day" | "week" | "month" | "year";
  signal?: AbortSignal;
  workerUrl?: string;
  fetcher?: typeof fetch;
}): Promise<BackendSearchCallResult> {
  const baseUrl = (params.workerUrl || getManagedWorkerUrl() || "").trim().replace(/\/+$/, "");
  if (!baseUrl) {
    return {
      ok: false,
      code: "UNAVAILABLE",
      message: "Managed search backend URL is not configured.",
    };
  }
  const token = (params.idToken || "").trim();
  if (!token) {
    return {
      ok: false,
      code: "AUTH_ERROR",
      message: "Sign in is required to use managed search.",
    };
  }
  const fetcher = params.fetcher ?? globalThis.fetch;
  try {
    const res = await fetcher(`${baseUrl}/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        query: params.query.trim().slice(0, 300),
        limit: params.limit ?? 5,
        language: params.language ?? "en",
        sources: params.sources ?? ["web"],
        ...(params.freshness ? { freshness: params.freshness } : {}),
      }),
      signal: params.signal,
    });

    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;

    if (res.status === 429 && isSearchQuotaExceededPayload(json)) {
      const resets = computeNextUtcResets();
      cachedUsageByUid.set(params.uid, {
        planId: json.planId || "free",
        planLabel: DEFAULT_SEARCH_PLANS[json.planId || "free"].label,
        dailyLimit: json.dailyLimit,
        dailyUsed: json.dailyUsed,
        dailyRemaining: Math.max(0, json.dailyLimit - json.dailyUsed),
        monthlyLimit: json.monthlyLimit,
        monthlyUsed: json.monthlyUsed,
        monthlyRemaining: Math.max(0, json.monthlyLimit - json.monthlyUsed),
        dailyResetAt: resets.dailyResetAt,
        monthlyResetAt: resets.monthlyResetAt,
        distributed: true,
        allowedProviders: DEFAULT_SEARCH_PLANS[json.planId || "free"].allowedProviders,
        fetchedAtMs: Date.now(),
      });
      return {
        ok: false,
        code: "SEARCH_QUOTA_EXCEEDED",
        quotaExceeded: json,
      };
    }

    if (res.status === 429) {
      return {
        ok: false,
        code: "RATE_LIMITED",
        message: "Too many search requests. Please wait a moment and try again.",
        statusCode: 429,
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        code: "AUTH_ERROR",
        message: "Please sign in again to continue using managed search.",
        statusCode: res.status,
      };
    }

    if (!res.ok || !json || json.ok !== true) {
      return {
        ok: false,
        code: "UNAVAILABLE",
        message:
          typeof json?.error === "string"
            ? json.error
            : `Search backend unavailable (HTTP ${res.status}).`,
        statusCode: res.status,
      };
    }

    const quotaSnapshot = normalizeUsageSnapshot(json.quota);
    if (quotaSnapshot) {
      cachedUsageByUid.set(params.uid, quotaSnapshot);
    }

    const items = Array.isArray(json.items)
      ? (json.items as NormalizedSearchItem[])
      : [];

    return {
      ok: true,
      items,
      coverage: typeof json.coverage === "string" ? json.coverage : "general_web",
      providersQueried: Array.isArray(json.providersQueried)
        ? (json.providersQueried as string[])
        : [],
      providersSucceeded: Array.isArray(json.providersSucceeded)
        ? (json.providersSucceeded as string[])
        : [],
      providersFailed: Array.isArray(json.providersFailed)
        ? (json.providersFailed as { providerId: string; code: string; message: string }[])
        : [],
      quota: quotaSnapshot,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: "Unable to reach search backend.",
    };
  }
}

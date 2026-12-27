/**
 * Centralized Search Plan & Quota Configuration (Phase 3 & Phase 4).
 *
 * Future monetization ready WITHOUT adding any billing or payment packages.
 * Only the `free` plan is active by default for standard authenticated users.
 *
 * Security invariants:
 * - Frontend plan definitions are informational / display-only.
 * - Authoritative quota limits and plan entitlements are enforced strictly on
 *   the trusted backend (Cloudflare Worker `/search` and `/search/usage`).
 * - Users can NEVER escalate their own plan from the client.
 */

export type SearchPlanId = "free" | "pro" | "premium" | "custom";

export interface SearchPlanDefinition {
  readonly id: SearchPlanId;
  readonly label: string;
  readonly active: boolean;
  readonly dailyLimit: number;
  readonly monthlyLimit: number;
  readonly maxResults: number;
  readonly priorityLevel: "standard" | "elevated" | "high";
  readonly allowedProviders: readonly string[];
  readonly requestsPerMinute: number;
  readonly features: {
    readonly webSearch: boolean;
    readonly newsSearch: boolean;
    readonly offlineCache: boolean;
    readonly byokSupported: boolean;
    readonly sourceComparison: boolean;
  };
}

export interface SearchQuotaExceededPayload {
  readonly error: "SEARCH_QUOTA_EXCEEDED";
  readonly dailyLimit: number;
  readonly dailyUsed: number;
  readonly monthlyLimit: number;
  readonly monthlyUsed: number;
  readonly resetAt: string;
  readonly scope?: "daily" | "monthly";
  readonly planId?: SearchPlanId;
}

export interface SearchUsageSnapshot {
  readonly planId: SearchPlanId;
  readonly planLabel: string;
  readonly dailyLimit: number;
  readonly dailyUsed: number;
  readonly dailyRemaining: number;
  readonly monthlyLimit: number;
  readonly monthlyUsed: number;
  readonly monthlyRemaining: number;
  readonly dailyResetAt: string;
  readonly monthlyResetAt: string;
  readonly distributed: boolean;
  readonly allowedProviders: readonly string[];
  readonly fetchedAtMs: number;
}

export const FREE_PLAN_DEFAULT_DAILY_LIMIT = 10;
export const FREE_PLAN_DEFAULT_MONTHLY_LIMIT = 200;

export const DEFAULT_SEARCH_PLANS: Readonly<Record<SearchPlanId, SearchPlanDefinition>> =
  Object.freeze({
    free: Object.freeze({
      id: "free",
      label: "Free Plan",
      active: true,
      dailyLimit: FREE_PLAN_DEFAULT_DAILY_LIMIT,
      monthlyLimit: FREE_PLAN_DEFAULT_MONTHLY_LIMIT,
      maxResults: 5,
      priorityLevel: "standard",
      allowedProviders: Object.freeze([
        "firecrawl",
        "wikimedia",
        "duckduckgo_instant",
        "custom_searxng",
      ]),
      requestsPerMinute: 10,
      features: Object.freeze({
        webSearch: true,
        newsSearch: true,
        offlineCache: true,
        byokSupported: true,
        sourceComparison: false,
      }),
    }),
    pro: Object.freeze({
      id: "pro",
      label: "Pro Plan (Planned)",
      active: false,
      dailyLimit: 100,
      monthlyLimit: 2_000,
      maxResults: 8,
      priorityLevel: "elevated",
      allowedProviders: Object.freeze([
        "firecrawl",
        "tavily",
        "wikimedia",
        "duckduckgo_instant",
        "custom_searxng",
      ]),
      requestsPerMinute: 30,
      features: Object.freeze({
        webSearch: true,
        newsSearch: true,
        offlineCache: true,
        byokSupported: true,
        sourceComparison: true,
      }),
    }),
    premium: Object.freeze({
      id: "premium",
      label: "Premium Plan (Planned)",
      active: false,
      dailyLimit: 500,
      monthlyLimit: 10_000,
      maxResults: 10,
      priorityLevel: "high",
      allowedProviders: Object.freeze([
        "firecrawl",
        "tavily",
        "exa",
        "wikimedia",
        "duckduckgo_instant",
        "custom_searxng",
      ]),
      requestsPerMinute: 60,
      features: Object.freeze({
        webSearch: true,
        newsSearch: true,
        offlineCache: true,
        byokSupported: true,
        sourceComparison: true,
      }),
    }),
    custom: Object.freeze({
      id: "custom",
      label: "Custom Plan",
      active: false,
      dailyLimit: 50,
      monthlyLimit: 1_000,
      maxResults: 10,
      priorityLevel: "elevated",
      allowedProviders: Object.freeze([
        "firecrawl",
        "tavily",
        "exa",
        "wikimedia",
        "duckduckgo_instant",
        "custom_searxng",
      ]),
      requestsPerMinute: 30,
      features: Object.freeze({
        webSearch: true,
        newsSearch: true,
        offlineCache: true,
        byokSupported: true,
        sourceComparison: true,
      }),
    }),
  });

export function getSearchPlanDefinition(planId?: string | null): SearchPlanDefinition {
  if (planId === "pro" || planId === "premium" || planId === "custom" || planId === "free") {
    return DEFAULT_SEARCH_PLANS[planId];
  }
  return DEFAULT_SEARCH_PLANS.free;
}

export function isSearchQuotaExceededPayload(
  raw: unknown
): raw is SearchQuotaExceededPayload {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const o = raw as Record<string, unknown>;
  return (
    o.error === "SEARCH_QUOTA_EXCEEDED" &&
    typeof o.dailyLimit === "number" &&
    typeof o.dailyUsed === "number" &&
    typeof o.monthlyLimit === "number" &&
    typeof o.monthlyUsed === "number" &&
    typeof o.resetAt === "string"
  );
}

export function formatSearchQuotaExceededMessage(
  payload: SearchQuotaExceededPayload
): string {
  const resetDate = new Date(payload.resetAt);
  const resetLabel = Number.isNaN(resetDate.getTime())
    ? payload.resetAt
    : `${resetDate.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  if (payload.monthlyUsed >= payload.monthlyLimit) {
    return `Monthly search limit reached (${payload.monthlyUsed}/${payload.monthlyLimit}). Resets on ${resetLabel}. You can also add a personal Search API key (BYOK) in Settings → Search & Knowledge.`;
  }
  return `Daily search limit reached (${payload.dailyUsed}/${payload.dailyLimit}). Resets at ${resetLabel}. You can also add a personal Search API key (BYOK) in Settings → Search & Knowledge.`;
}

export function computeNextUtcResets(nowMs = Date.now()): {
  dailyResetAt: string;
  monthlyResetAt: string;
} {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  return {
    dailyResetAt: new Date(Date.UTC(y, m, day + 1, 0, 0, 0, 0)).toISOString(),
    monthlyResetAt: new Date(Date.UTC(y, m + 1, 1, 0, 0, 0, 0)).toISOString(),
  };
}

/**
 * Provider-Independent Search Provider Registry (Phase 2).
 *
 * Supports 5+ independent search provider adapters (primary, secondary, and
 * fallback) with:
 * - Independent registration without modifying the Agent Orchestrator
 * - Configurable priority ordering and per-provider enable/disable toggles
 * - Per-provider timeout & retry policy overrides
 * - Per-provider API consumption tracking (kept separate from logical user quota)
 * - URL canonicalization & normalized title/snippet deduplication
 */

import type {
  NormalizedSearchItem,
  SearchProviderAdapter,
  SearchProviderConsumptionStats,
  SearchProviderErrorCode,
} from "./types";

export interface RegisteredSearchProviderConfig {
  readonly enabled?: boolean;
  readonly priority?: number;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
}

interface InternalProviderEntry {
  adapter: SearchProviderAdapter;
  enabled: boolean;
  priority: number;
  timeoutMs: number;
  maxRetries: number;
  calls: number;
  successes: number;
  failures: number;
  creditsUsed: number;
  lastCalledAtMs: number;
  lastErrorCode?: SearchProviderErrorCode;
}

export interface SearchProviderRegistryEntry {
  readonly adapter: SearchProviderAdapter;
  readonly enabled: boolean;
  readonly priority: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
}

const DEFAULT_FALLBACK_TIMEOUT_MS = 6_000;

export class SearchProviderRegistry {
  private readonly entries = new Map<string, InternalProviderEntry>();

  register(
    adapter: SearchProviderAdapter,
    config: RegisteredSearchProviderConfig = {}
  ): void {
    const id = adapter.id.trim();
    if (!id) {
      throw new Error("Search provider adapter id cannot be empty.");
    }
    const existing = this.entries.get(id);
    const defaultPriority = adapter.metadata?.defaultPriority ?? 100;
    const defaultTimeoutMs =
      adapter.metadata?.defaultTimeoutMs ?? DEFAULT_FALLBACK_TIMEOUT_MS;
    const defaultMaxRetries = adapter.metadata?.defaultMaxRetries ?? 0;

    this.entries.set(id, {
      adapter,
      enabled: config.enabled ?? adapter.enabledByDefault,
      priority:
        typeof config.priority === "number" && Number.isFinite(config.priority)
          ? Math.floor(config.priority)
          : existing?.priority ?? defaultPriority,
      timeoutMs:
        typeof config.timeoutMs === "number" && Number.isInteger(config.timeoutMs)
          ? Math.max(100, Math.min(config.timeoutMs, 15_000))
          : existing?.timeoutMs ?? defaultTimeoutMs,
      maxRetries:
        typeof config.maxRetries === "number" && Number.isInteger(config.maxRetries)
          ? Math.max(0, Math.min(config.maxRetries, 2))
          : existing?.maxRetries ?? defaultMaxRetries,
      calls: existing?.calls ?? 0,
      successes: existing?.successes ?? 0,
      failures: existing?.failures ?? 0,
      creditsUsed: existing?.creditsUsed ?? 0,
      lastCalledAtMs: existing?.lastCalledAtMs ?? 0,
      lastErrorCode: existing?.lastErrorCode,
    });
  }

  has(providerId: string): boolean {
    return this.entries.has(providerId);
  }

  get(providerId: string): SearchProviderRegistryEntry | undefined {
    const entry = this.entries.get(providerId);
    if (!entry) return undefined;
    return Object.freeze({
      adapter: entry.adapter,
      enabled: entry.enabled,
      priority: entry.priority,
      timeoutMs: entry.timeoutMs,
      maxRetries: entry.maxRetries,
    });
  }

  setEnabled(providerId: string, enabled: boolean): boolean {
    const entry = this.entries.get(providerId);
    if (!entry) return false;
    entry.enabled = enabled;
    return true;
  }

  setPriority(providerId: string, priority: number): boolean {
    const entry = this.entries.get(providerId);
    if (!entry || !Number.isFinite(priority)) return false;
    entry.priority = Math.floor(priority);
    return true;
  }

  updateConfig(providerId: string, config: RegisteredSearchProviderConfig): boolean {
    const entry = this.entries.get(providerId);
    if (!entry) return false;
    if (typeof config.enabled === "boolean") {
      entry.enabled = config.enabled;
    }
    if (typeof config.priority === "number" && Number.isFinite(config.priority)) {
      entry.priority = Math.floor(config.priority);
    }
    if (typeof config.timeoutMs === "number" && Number.isInteger(config.timeoutMs)) {
      entry.timeoutMs = Math.max(100, Math.min(config.timeoutMs, 15_000));
    }
    if (typeof config.maxRetries === "number" && Number.isInteger(config.maxRetries)) {
      entry.maxRetries = Math.max(0, Math.min(config.maxRetries, 2));
    }
    return true;
  }

  listAll(): readonly SearchProviderRegistryEntry[] {
    return Object.freeze(
      Array.from(this.entries.values())
        .sort((a, b) => a.priority - b.priority || a.adapter.id.localeCompare(b.adapter.id))
        .map((entry) =>
          Object.freeze({
            adapter: entry.adapter,
            enabled: entry.enabled,
            priority: entry.priority,
            timeoutMs: entry.timeoutMs,
            maxRetries: entry.maxRetries,
          })
        )
    );
  }

  listEnabled(allowlistIds?: readonly string[]): readonly SearchProviderRegistryEntry[] {
    const ordered = this.listAll().filter((entry) => entry.enabled);
    if (!allowlistIds || allowlistIds.length === 0) {
      return ordered;
    }
    const allow = new Set(allowlistIds);
    return Object.freeze(ordered.filter((entry) => allow.has(entry.adapter.id)));
  }

  recordOutcome(params: {
    providerId: string;
    ok: boolean;
    creditsUsed?: number;
    errorCode?: SearchProviderErrorCode;
    nowMs?: number;
  }): void {
    const entry = this.entries.get(params.providerId);
    if (!entry) return;
    entry.calls += 1;
    entry.lastCalledAtMs = params.nowMs ?? Date.now();
    if (params.ok) {
      entry.successes += 1;
      entry.creditsUsed += Math.max(0, params.creditsUsed ?? 0);
      entry.lastErrorCode = undefined;
    } else {
      entry.failures += 1;
      entry.lastErrorCode = params.errorCode;
    }
  }

  getConsumptionStats(): readonly SearchProviderConsumptionStats[] {
    return Object.freeze(
      Array.from(this.entries.values()).map((entry) =>
        Object.freeze({
          providerId: entry.adapter.id,
          calls: entry.calls,
          successes: entry.successes,
          failures: entry.failures,
          creditsUsed: entry.creditsUsed,
          lastCalledAtMs: entry.lastCalledAtMs,
          ...(entry.lastErrorCode ? { lastErrorCode: entry.lastErrorCode } : {}),
        })
      )
    );
  }

  resetStats(): void {
    for (const entry of this.entries.values()) {
      entry.calls = 0;
      entry.successes = 0;
      entry.failures = 0;
      entry.creditsUsed = 0;
      entry.lastCalledAtMs = 0;
      entry.lastErrorCode = undefined;
    }
  }
}

/**
 * Canonicalizes URLs for cross-provider deduplication by stripping fragments,
 * trailing slashes, `www.` prefix, and common tracking query parameters.
 */
export function canonicalizeSearchUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    parsed.hostname = host;
    const stripParams = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "ref", "fbclid", "gclid"];
    for (const param of stripParams) {
      parsed.searchParams.delete(param);
    }
    const normalizedPath = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
    parsed.pathname = normalizedPath;
    return parsed.toString();
  } catch {
    return rawUrl.replace(/#.*$/, "").trim().toLowerCase();
  }
}

function normalizeTitleFingerprint(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/**
 * Deduplicates normalized items across multiple providers while preserving the
 * highest-priority provider's attribution and metadata (filling in `publishedAt`
 * or `domain` if a later duplicate supplies them).
 */
export function deduplicateAcrossProviders(
  items: readonly NormalizedSearchItem[],
  limit: number
): readonly NormalizedSearchItem[] {
  const cap = Math.max(0, Math.min(limit, 20));
  const byUrl = new Map<string, number>();
  const byTitle = new Map<string, number>();
  const output: NormalizedSearchItem[] = [];

  for (const item of items) {
    const canonicalUrl = canonicalizeSearchUrl(item.url);
    const titleKey = normalizeTitleFingerprint(item.title);

    const existingUrlIdx = byUrl.get(canonicalUrl);
    const existingTitleIdx =
      titleKey.length >= 16 ? byTitle.get(titleKey) : undefined;
    const dupIdx = existingUrlIdx ?? existingTitleIdx;

    if (dupIdx !== undefined) {
      const prev = output[dupIdx];
      const mergedPublished = prev.publishedAt || item.publishedAt;
      const mergedDomain = prev.domain || item.domain;
      const mergedSnippet =
        prev.snippet.length >= item.snippet.length ? prev.snippet : item.snippet;
      output[dupIdx] = Object.freeze({
        ...prev,
        snippet: mergedSnippet,
        ...(mergedPublished ? { publishedAt: mergedPublished } : {}),
        ...(mergedDomain ? { domain: mergedDomain } : {}),
      });
      continue;
    }

    if (output.length >= cap) continue;
    const nextIdx = output.length;
    byUrl.set(canonicalUrl, nextIdx);
    if (titleKey.length >= 16) {
      byTitle.set(titleKey, nextIdx);
    }
    output.push(item);
  }

  return Object.freeze(output);
}

/**
 * Persistent, Deduplicated Knowledge Cache (Phases 6–7).
 *
 * Security & privacy invariants:
 * - Pure JS hashing (zero Node `crypto` imports) for full Capacitor Android/iOS compatibility.
 * - Strict UID isolation on all reads, writes, evictions, and clears.
 * - Never persists API keys, bearer tokens, or non-cacheable provider items
 *   (`allowPersistentCache === false`).
 * - Always validates HTTPS URLs and strips control characters/HTML before caching.
 * - Clearly marks offline/cached retrievals with `isCached: true`, `isStale`, and `retrievedAt`.
 */

import { canonicalizeSearchUrl } from "../agents/searchProviders/searchProviderRegistry";
import type { AgentSourceItem } from "../agents/types";
import {
  clearKnowledgeCacheForUid,
  getKnowledgeCacheStats,
  pruneKnowledgeCache,
  queryKnowledgeCache,
  upsertKnowledgeCacheEntries,
  type KnowledgeCacheRow,
} from "../storage/sqliteStore";
import { SEARCH_PROVIDER_CATALOG } from "./searchProviderSettings";

export type KnowledgeCacheCategory =
  | "news"
  | "current_events"
  | "general_web"
  | "tech_docs"
  | "historical"
  | "encyclopedic";

export const DEFAULT_CACHE_MAX_ENTRIES = 300;
export const DEFAULT_CACHE_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB per UID

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const KNOWLEDGE_CACHE_TTL_MS: Readonly<Record<KnowledgeCacheCategory, number>> = Object.freeze({
  news: 15 * MINUTE_MS,
  current_events: 15 * MINUTE_MS,
  general_web: 6 * HOUR_MS,
  tech_docs: 24 * HOUR_MS,
  historical: 7 * DAY_MS,
  encyclopedic: 7 * DAY_MS,
});

const PROVIDER_CACHEABLE_MAP = new Map<string, boolean>(
  SEARCH_PROVIDER_CATALOG.map((item) => [item.id, item.allowPersistentCache])
);

export function isProviderCacheable(
  providerId: string | undefined,
  explicitOverride?: boolean
): boolean {
  if (typeof explicitOverride === "boolean") return explicitOverride;
  if (!providerId) return true;
  const normalized = providerId.trim().toLowerCase();
  if (PROVIDER_CACHEABLE_MAP.has(normalized)) {
    return Boolean(PROVIDER_CACHEABLE_MAP.get(normalized));
  }
  return true;
}

export function normalizeCacheQuery(rawQuery: string): string {
  return (rawQuery || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

/**
 * Pure-JS 64-bit dual FNV-1a content fingerprint (deterministic, fast, zero Node deps).
 */
export function computeContentFingerprint(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function extractDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function sanitizeText(raw: string, maxLen: number): string {
  return (raw || "")
    .replace(/<[^>]{0,200}>/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function getTtlMsForCategory(category: KnowledgeCacheCategory): number {
  return KNOWLEDGE_CACHE_TTL_MS[category] ?? KNOWLEDGE_CACHE_TTL_MS.general_web;
}

export interface CacheWriteOptions {
  readonly uid: string;
  readonly query: string;
  readonly language?: string;
  readonly category?: KnowledgeCacheCategory;
  readonly items: readonly AgentSourceItem[];
  readonly providerCacheableOverride?: Readonly<Record<string, boolean>>;
  readonly nowMs?: number;
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}

export interface CacheWriteResult {
  readonly storedCount: number;
  readonly skippedNonCacheable: number;
  readonly deduplicatedCount: number;
  readonly evictedCount: number;
}

export async function cacheKnowledgeItems(
  options: CacheWriteOptions
): Promise<CacheWriteResult> {
  const uid = options.uid.trim();
  const queryNorm = normalizeCacheQuery(options.query);
  if (!uid || !queryNorm || options.items.length === 0) {
    return {
      storedCount: 0,
      skippedNonCacheable: 0,
      deduplicatedCount: 0,
      evictedCount: 0,
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const category = options.category ?? "general_web";
  const ttlMs = getTtlMsForCategory(category);
  const language = (options.language || "en").trim().toLowerCase().slice(0, 8) || "en";

  const seenUrls = new Set<string>();
  const seenHashes = new Set<string>();
  const rows: KnowledgeCacheRow[] = [];
  let skippedNonCacheable = 0;
  let deduplicatedCount = 0;

  for (const item of options.items) {
    if (!item || !isSafeHttpsUrl(item.url)) continue;

    const providerId = (item.providerId || item.source || "unknown")
      .trim()
      .toLowerCase()
      .slice(0, 48);
    const override = options.providerCacheableOverride?.[providerId];
    if (!isProviderCacheable(providerId, override)) {
      skippedNonCacheable += 1;
      continue;
    }

    const urlCanonical = canonicalizeSearchUrl(item.url);
    const title = sanitizeText(item.title, 200);
    const snippet = sanitizeText(item.snippet, 600);
    if (!title) continue;

    const contentHash = computeContentFingerprint(
      `${title.toLowerCase()}|${snippet.toLowerCase()}`
    );

    if (seenUrls.has(urlCanonical) || seenHashes.has(contentHash)) {
      deduplicatedCount += 1;
      continue;
    }
    seenUrls.add(urlCanonical);
    seenHashes.add(contentHash);

    const id = `kc_${computeContentFingerprint(`${uid}|${urlCanonical}`)}`;
    const retrievedAtMs =
      item.retrievedAt && Number.isFinite(Date.parse(item.retrievedAt))
        ? Date.parse(item.retrievedAt)
        : nowMs;

    const row: KnowledgeCacheRow = {
      id,
      uid,
      queryNorm,
      urlCanonical,
      contentHash,
      providerId,
      sourceLabel: sanitizeText(item.source || providerId, 80),
      title,
      snippet,
      domain: sanitizeText(item.domain || extractDomain(urlCanonical), 120),
      language,
      category,
      publishedAt: item.publishedAt ? sanitizeText(item.publishedAt, 40) : null,
      retrievedAtMs,
      lastVerifiedAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
      relevanceMetaJson: null,
      sizeBytes: 0,
    };
    row.sizeBytes =
      title.length * 2 +
      snippet.length * 2 +
      urlCanonical.length +
      queryNorm.length +
      160;
    rows.push(row);
  }

  if (rows.length === 0) {
    return {
      storedCount: 0,
      skippedNonCacheable,
      deduplicatedCount,
      evictedCount: 0,
    };
  }

  await upsertKnowledgeCacheEntries(uid, rows);
  const { evictedCount } = await pruneKnowledgeCache(uid, {
    nowMs,
    maxEntries: options.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES,
    maxBytes: options.maxBytes ?? DEFAULT_CACHE_MAX_BYTES,
  });

  return {
    storedCount: rows.length,
    skippedNonCacheable,
    deduplicatedCount,
    evictedCount,
  };
}

export interface CachedKnowledgeRetrievalResult {
  readonly items: readonly AgentSourceItem[];
  readonly hasStale: boolean;
  readonly oldestRetrievedAt: string | null;
  readonly newestRetrievedAt: string | null;
}

function tokenizeQuery(queryNorm: string): string[] {
  return queryNorm
    .split(/\s+/)
    .filter((tok) => tok.length >= 2);
}

export async function retrieveCachedKnowledge(params: {
  uid: string;
  query: string;
  language?: string;
  limit?: number;
  allowStale?: boolean;
  nowMs?: number;
}): Promise<CachedKnowledgeRetrievalResult> {
  const uid = params.uid.trim();
  const queryNorm = normalizeCacheQuery(params.query);
  if (!uid || !queryNorm) {
    return { items: [], hasStale: false, oldestRetrievedAt: null, newestRetrievedAt: null };
  }

  const nowMs = params.nowMs ?? Date.now();
  const limit = Math.max(1, Math.min(params.limit ?? 5, 12));
  const allowStale = params.allowStale ?? true;

  // Check exact query matches first, then scan recent entries for token overlap
  const exact = await queryKnowledgeCache(uid, {
    queryNorm,
    limit: 20,
  });
  const broader = exact.length >= limit ? exact : await queryKnowledgeCache(uid, { limit: 150 });
  const tokens = tokenizeQuery(queryNorm);

  const scored = broader
    .filter((row) => isSafeHttpsUrl(row.urlCanonical))
    .filter((row) => allowStale || row.expiresAtMs > nowMs)
    .map((row) => {
      let score = 0;
      if (row.queryNorm === queryNorm) score += 100;
      const haystack = `${row.queryNorm} ${row.title.toLowerCase()} ${row.snippet.toLowerCase()}`;
      for (const tok of tokens) {
        if (haystack.includes(tok)) score += 12;
      }
      if (params.language && row.language === params.language.toLowerCase()) {
        score += 5;
      }
      if (row.expiresAtMs > nowMs) {
        score += 8;
      }
      return { row, score };
    })
    .filter((entry) => entry.score >= (tokens.length > 0 ? 12 : 100))
    .sort((a, b) => b.score - a.score || b.row.lastVerifiedAtMs - a.row.lastVerifiedAtMs);

  const seenUrls = new Set<string>();
  const seenHashes = new Set<string>();
  const selected: KnowledgeCacheRow[] = [];
  for (const entry of scored) {
    if (seenUrls.has(entry.row.urlCanonical) || seenHashes.has(entry.row.contentHash)) {
      continue;
    }
    seenUrls.add(entry.row.urlCanonical);
    seenHashes.add(entry.row.contentHash);
    selected.push(entry.row);
    if (selected.length >= limit) break;
  }

  let hasStale = false;
  let minTs = Infinity;
  let maxTs = 0;
  const items: AgentSourceItem[] = selected.map((row) => {
    if (row.expiresAtMs <= nowMs) hasStale = true;
    if (row.retrievedAtMs > 0 && row.retrievedAtMs < minTs) minTs = row.retrievedAtMs;
    if (row.retrievedAtMs > maxTs) maxTs = row.retrievedAtMs;
    return {
      title: row.title,
      url: row.urlCanonical,
      snippet: row.snippet,
      source: row.sourceLabel,
      domain: row.domain || extractDomain(row.urlCanonical),
      providerId: row.providerId,
      ...(row.publishedAt ? { publishedAt: row.publishedAt } : {}),
      retrievedAt: new Date(row.retrievedAtMs || nowMs).toISOString(),
      isCached: true,
    };
  });

  return {
    items,
    hasStale,
    oldestRetrievedAt: Number.isFinite(minTs) ? new Date(minTs).toISOString() : null,
    newestRetrievedAt: maxTs > 0 ? new Date(maxTs).toISOString() : null,
  };
}

export async function clearUserKnowledgeCache(uid: string): Promise<void> {
  await clearKnowledgeCacheForUid(uid);
}

export async function getUserKnowledgeCacheStats(uid: string): Promise<{
  entryCount: number;
  estimatedBytes: number;
}> {
  return await getKnowledgeCacheStats(uid);
}

export async function evictExpiredKnowledgeCache(
  uid: string,
  nowMs = Date.now(),
  maxEntries = DEFAULT_CACHE_MAX_ENTRIES,
  maxBytes = DEFAULT_CACHE_MAX_BYTES
): Promise<{ evictedCount: number }> {
  return await pruneKnowledgeCache(uid, { nowMs, maxEntries, maxBytes });
}

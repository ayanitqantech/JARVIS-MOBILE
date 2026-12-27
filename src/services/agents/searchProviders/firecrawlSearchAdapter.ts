/**
 * Firecrawl Search API v2 Adapter (`POST https://api.firecrawl.dev/v2/search`).
 *
 * Official resources:
 * - https://github.com/firecrawl/firecrawl
 * - https://docs.firecrawl.dev/
 * - https://www.firecrawl.dev/search
 *
 * Verified live keyless response (2026-12-27):
 * - Web search: HTTP 200, `access-control-allow-origin: *`, `data.web[]`
 * - News search: HTTP 200 with `sources: ["news"]`, `data.news[]`
 *
 * Security & reliability invariants:
 * - Supports optional API key (Worker secret or user BYOK); never hardcoded or logged.
 * - Keyless access is rate-limited per caller IP — never assume unlimited free usage.
 * - Validates HTTPS source URLs, strips Markdown/HTML, decodes entities, and bounds response bytes.
 * - Respects AbortSignal cancellation, per-provider timeout, and bounded transient retry.
 */

import { redactAgentText } from "../resultFormatter";
import {
  MAX_SEARCH_RESPONSE_BYTES,
  buildNormalizedSearchItem,
  classifyFetchError,
  classifyHttpFailure,
  createTimeoutLinkedSignal,
  isLikelyHtmlOrChallenge,
  isPlainObject,
  readBoundedResponseText,
} from "./httpHelpers";
import type {
  NormalizedSearchItem,
  SearchFetchFunction,
  SearchProviderAdapter,
  SearchProviderOutcome,
  SearchQueryRequest,
  SearchSourceKind,
} from "./types";

export const FIRECRAWL_PROVIDER_ID = "firecrawl";
export const FIRECRAWL_SEARCH_ENDPOINT = "https://api.firecrawl.dev/v2/search";
export const FIRECRAWL_DEFAULT_TIMEOUT_MS = 6_500;
export const FIRECRAWL_MAX_RETRIES = 1;

export interface FirecrawlSearchAdapterOptions {
  /** Optional static API key (e.g. server/Worker secret). NEVER hardcode in frontend! */
  readonly apiKey?: string;
  /** Optional resolver invoked per call for dynamic BYOK keys. */
  readonly resolveApiKey?: () => string | undefined | Promise<string | undefined>;
  /** When true, fail with `misconfigured` instead of falling back to keyless mode if no key exists. */
  readonly requireApiKey?: boolean;
  /** Optional injectable fetch for deterministic unit tests. */
  readonly fetchImpl?: SearchFetchFunction;
  /** Optional clock for deterministic timestamps. */
  readonly nowMs?: () => number;
  /** Maximum accepted response size in bytes. */
  readonly maxResponseBytes?: number;
  /** Maximum transient retries (0 or 1). */
  readonly maxRetries?: number;
}

/**
 * Strips common Markdown syntax from Firecrawl descriptions/snippets before
 * HTML/text sanitization so downstream LLM synthesis receives clean plain text.
 */
export function stripMarkdownFormatting(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]{1,200})`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}/g, "$1")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveHostname(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return undefined;
  }
}

function mapFreshnessToTbs(freshness: SearchQueryRequest["freshness"]): string | undefined {
  switch (freshness) {
    case "day":
      return "qdr:d";
    case "week":
      return "qdr:w";
    case "month":
      return "qdr:m";
    case "year":
      return "qdr:y";
    default:
      return undefined;
  }
}

function parseFirecrawlDate(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Accept ISO dates or readable date strings returned by Firecrawl news API;
  // never invent dates when missing.
  return redactAgentText(trimmed, 64) || undefined;
}

function parseFirecrawlItems(
  payload: unknown,
  retrievedAt: string,
  limit: number
): { items: readonly NormalizedSearchItem[]; creditsUsed?: number; hasNews: boolean } {
  if (!isPlainObject(payload)) {
    return { items: [], hasNews: false };
  }
  const creditsUsed =
    typeof payload.creditsUsed === "number" && Number.isFinite(payload.creditsUsed)
      ? Math.max(0, payload.creditsUsed)
      : undefined;

  const data = isPlainObject(payload.data) ? payload.data : payload;
  const webEntries = Array.isArray(data.web) ? data.web : [];
  const newsEntries = Array.isArray(data.news) ? data.news : [];

  const collected: NormalizedSearchItem[] = [];
  const pushEntry = (entry: unknown, sourceLabel: string) => {
    if (!isPlainObject(entry) || collected.length >= limit) return;
    const rawSnippet =
      typeof entry.snippet === "string"
        ? entry.snippet
        : typeof entry.description === "string"
          ? entry.description
          : typeof entry.markdown === "string"
            ? entry.markdown
            : "";
    const cleanedSnippet = stripMarkdownFormatting(rawSnippet);
    const publishedAt =
      parseFirecrawlDate(entry.date) ??
      parseFirecrawlDate(entry.publishedDate) ??
      parseFirecrawlDate(entry.published_at);

    const normalized = buildNormalizedSearchItem({
      title: entry.title,
      url: entry.url,
      snippet: cleanedSnippet,
      source: sourceLabel,
      providerId: FIRECRAWL_PROVIDER_ID,
      retrievedAt,
      publishedAt,
    });
    if (!normalized) return;
    const domain = resolveHostname(normalized.url);
    collected.push(
      Object.freeze({
        ...normalized,
        ...(domain ? { domain } : {}),
      })
    );
  };

  // Prioritize news entries when present (freshness / news queries).
  for (const entry of newsEntries) {
    pushEntry(entry, "Firecrawl News");
  }
  for (const entry of webEntries) {
    pushEntry(entry, "Firecrawl Search");
  }

  return {
    items: Object.freeze(collected),
    creditsUsed,
    hasNews: newsEntries.length > 0,
  };
}

export function createFirecrawlSearchAdapter(
  options: FirecrawlSearchAdapterOptions = {}
): SearchProviderAdapter {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const nowMs = options.nowMs ?? (() => Date.now());
  const maxResponseBytes = options.maxResponseBytes ?? MAX_SEARCH_RESPONSE_BYTES;
  const maxRetries =
    typeof options.maxRetries === "number" && Number.isInteger(options.maxRetries)
      ? Math.max(0, Math.min(options.maxRetries, 2))
      : FIRECRAWL_MAX_RETRIES;

  return {
    id: FIRECRAWL_PROVIDER_ID,
    label: "Firecrawl Search",
    coverage: "general_web",
    enabledByDefault: true,
    metadata: Object.freeze({
      defaultPriority: 10,
      supportsNews: true,
      supportsKeyless: true,
      supportsByok: true,
      allowPersistentCache: true,
      defaultTimeoutMs: FIRECRAWL_DEFAULT_TIMEOUT_MS,
      defaultMaxRetries: FIRECRAWL_MAX_RETRIES,
      licenseSummary: "Firecrawl hosted Search API v2 (commercial terms apply).",
      freeTierNote:
        "Keyless access is rate-limited per IP; free API accounts include limited monthly credits (~2 credits per 10 results). Not unlimited.",
    }),

    async search(request: SearchQueryRequest): Promise<SearchProviderOutcome> {
      const query = request.query.trim();
      if (!query) {
        return {
          ok: false,
          providerId: FIRECRAWL_PROVIDER_ID,
          providerLabel: "Firecrawl Search",
          code: "invalid_response",
          message: "Firecrawl search query cannot be empty.",
          retryable: false,
        };
      }

      if (typeof fetchImpl !== "function") {
        return {
          ok: false,
          providerId: FIRECRAWL_PROVIDER_ID,
          providerLabel: "Firecrawl Search",
          code: "network_error",
          message: "Network fetch API is unavailable in this environment.",
          retryable: false,
        };
      }

      const resolvedKey = (
        request.apiKey ??
        (options.resolveApiKey ? await options.resolveApiKey() : undefined) ??
        options.apiKey ??
        ""
      ).trim();

      if (options.requireApiKey && !resolvedKey) {
        return {
          ok: false,
          providerId: FIRECRAWL_PROVIDER_ID,
          providerLabel: "Firecrawl Search",
          code: "misconfigured",
          message: "Firecrawl API key is required for this mode.",
          retryable: false,
        };
      }

      const limit = Math.max(1, Math.min(Math.floor(request.limit || 5), 10));
      const requestedSources: readonly SearchSourceKind[] =
        request.sources && request.sources.length > 0
          ? request.sources.filter((s): s is SearchSourceKind => s === "web" || s === "news")
          : ["web"];
      const tbs = mapFreshnessToTbs(request.freshness);
      const lang = request.language && request.language !== "bilingual" ? request.language.slice(0, 8) : undefined;

      const bodyObj: Record<string, unknown> = {
        query: query.slice(0, 300),
        limit,
        ...(requestedSources.length > 0 ? { sources: requestedSources } : {}),
        ...(tbs ? { tbs } : {}),
        ...(lang ? { lang } : {}),
      };
      const serializedBody = JSON.stringify(bodyObj);

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
      };
      if (resolvedKey) {
        headers.Authorization = `Bearer ${resolvedKey}`;
      }

      const credentialMode = resolvedKey
        ? request.apiKey || options.resolveApiKey
          ? "byok"
          : "managed"
        : "keyless";

      let lastFailure: Extract<SearchProviderOutcome, { ok: false }> | null = null;

      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        if (request.signal.aborted) {
          return {
            ok: false,
            providerId: FIRECRAWL_PROVIDER_ID,
            providerLabel: "Firecrawl Search",
            code: "aborted",
            message: "Firecrawl search was cancelled.",
            retryable: false,
          };
        }

        const linked = createTimeoutLinkedSignal(
          request.signal,
          request.timeoutMs || FIRECRAWL_DEFAULT_TIMEOUT_MS
        );

        try {
          const response = await fetchImpl(FIRECRAWL_SEARCH_ENDPOINT, {
            method: "POST",
            credentials: "omit",
            redirect: "follow",
            headers,
            body: serializedBody,
            signal: linked.signal,
          });

          if (!response.ok) {
            const failure =
              response.status === 401 || response.status === 403
                ? {
                    code: (resolvedKey ? "auth_error" : "blocked") as "auth_error" | "blocked",
                    message: resolvedKey
                      ? `Firecrawl rejected the configured API key (HTTP ${response.status}).`
                      : `Firecrawl blocked this keyless request (HTTP ${response.status}).`,
                    retryable: false,
                    statusCode: response.status,
                  }
                : classifyHttpFailure(response.status, "Firecrawl Search");
            lastFailure = {
              ok: false,
              providerId: FIRECRAWL_PROVIDER_ID,
              providerLabel: "Firecrawl Search",
              ...failure,
            };
            // Never retry 4xx auth/rate-limit rejections blindly inside the adapter.
            if (!failure.retryable || response.status === 429) {
              return lastFailure;
            }
            continue;
          }

          const contentType = response.headers.get("content-type") || "";
          const bodyRead = await readBoundedResponseText(
            response,
            maxResponseBytes,
            linked.signal
          );
          if (!bodyRead.ok) {
            lastFailure = {
              ok: false,
              providerId: FIRECRAWL_PROVIDER_ID,
              providerLabel: "Firecrawl Search",
              code: bodyRead.code,
              message: bodyRead.message,
              retryable: bodyRead.code === "network_error",
            };
            if (!lastFailure.retryable) return lastFailure;
            continue;
          }

          if (isLikelyHtmlOrChallenge(bodyRead.text, contentType)) {
            return {
              ok: false,
              providerId: FIRECRAWL_PROVIDER_ID,
              providerLabel: "Firecrawl Search",
              code: "blocked",
              message: "Firecrawl returned an unexpected HTML/challenge response.",
              retryable: false,
            };
          }

          let parsed: unknown;
          try {
            parsed = JSON.parse(bodyRead.text);
          } catch {
            return {
              ok: false,
              providerId: FIRECRAWL_PROVIDER_ID,
              providerLabel: "Firecrawl Search",
              code: "invalid_response",
              message: "Firecrawl returned malformed JSON.",
              retryable: false,
            };
          }

          if (isPlainObject(parsed) && parsed.success === false) {
            return {
              ok: false,
              providerId: FIRECRAWL_PROVIDER_ID,
              providerLabel: "Firecrawl Search",
              code: "invalid_response",
              message: "Firecrawl reported an unsuccessful search response.",
              retryable: false,
            };
          }

          const retrievedAt = new Date(nowMs()).toISOString();
          const { items, creditsUsed, hasNews } = parseFirecrawlItems(
            parsed,
            retrievedAt,
            limit
          );

          return {
            ok: true,
            providerId: FIRECRAWL_PROVIDER_ID,
            providerLabel: "Firecrawl Search",
            coverage: hasNews && requestedSources.includes("news") ? "news" : "general_web",
            items,
            attribution: Object.freeze({
              text: "Results via Firecrawl Search API",
              url: "https://www.firecrawl.dev/search",
            }),
            ...(creditsUsed !== undefined ? { creditsUsed } : {}),
            credentialMode,
          };
        } catch (err) {
          const classified = classifyFetchError(err, request.signal, linked.didTimeout());
          lastFailure = {
            ok: false,
            providerId: FIRECRAWL_PROVIDER_ID,
            providerLabel: "Firecrawl Search",
            ...classified,
          };
          if (!classified.retryable) {
            return lastFailure;
          }
        } finally {
          linked.cleanup();
        }
      }

      return (
        lastFailure ?? {
          ok: false,
          providerId: FIRECRAWL_PROVIDER_ID,
          providerLabel: "Firecrawl Search",
          code: "network_error",
          message: "Firecrawl search failed after retrying.",
          retryable: true,
        }
      );
    },
  };
}

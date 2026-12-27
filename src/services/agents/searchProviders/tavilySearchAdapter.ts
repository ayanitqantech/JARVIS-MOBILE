/**
 * Tavily Search API Adapter (`POST https://api.tavily.com/search`).
 *
 * Audit status (2026-12-27):
 * - Commercial SaaS API, Researcher Free Tier: 1,000 credits/mo, no credit card.
 * - Requires an API key (NO keyless mode).
 * - Disabled by default unless a user BYOK key or Worker secret is configured.
 * - Never silently falls back to any managed key when a BYOK key is configured.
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
} from "./types";

export const TAVILY_PROVIDER_ID = "tavily";
export const TAVILY_SEARCH_ENDPOINT = "https://api.tavily.com/search";
export const TAVILY_DEFAULT_TIMEOUT_MS = 6_500;

export interface TavilySearchAdapterOptions {
  readonly apiKey?: string;
  readonly resolveApiKey?: () => string | undefined | Promise<string | undefined>;
  readonly fetchImpl?: SearchFetchFunction;
  readonly nowMs?: () => number;
  readonly maxResponseBytes?: number;
}

function resolveHostname(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return undefined;
  }
}

export function createTavilySearchAdapter(
  options: TavilySearchAdapterOptions = {}
): SearchProviderAdapter {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const nowMs = options.nowMs ?? (() => Date.now());
  const maxResponseBytes = options.maxResponseBytes ?? MAX_SEARCH_RESPONSE_BYTES;

  return {
    id: TAVILY_PROVIDER_ID,
    label: "Tavily Search",
    coverage: "general_web",
    enabledByDefault: false,
    metadata: Object.freeze({
      defaultPriority: 20,
      supportsNews: true,
      supportsKeyless: false,
      supportsByok: true,
      allowPersistentCache: true,
      defaultTimeoutMs: TAVILY_DEFAULT_TIMEOUT_MS,
      defaultMaxRetries: 0,
      licenseSummary: "Tavily hosted Search API (API key required; commercial OK).",
      freeTierNote:
        "Free Researcher plan offers ~1,000 credits/month without credit card (1 credit basic / 2 advanced).",
    }),

    async search(request: SearchQueryRequest): Promise<SearchProviderOutcome> {
      const apiKey = (
        request.apiKey ??
        (options.resolveApiKey ? await options.resolveApiKey() : undefined) ??
        options.apiKey ??
        ""
      ).trim();

      if (!apiKey) {
        return {
          ok: false,
          providerId: TAVILY_PROVIDER_ID,
          providerLabel: "Tavily Search",
          code: "misconfigured",
          message: "Tavily requires an API key.",
          retryable: false,
        };
      }

      const query = request.query.trim();
      if (!query) {
        return {
          ok: false,
          providerId: TAVILY_PROVIDER_ID,
          providerLabel: "Tavily Search",
          code: "invalid_response",
          message: "Tavily search query cannot be empty.",
          retryable: false,
        };
      }

      const isNews = Boolean(request.sources?.includes("news"));
      const limit = Math.max(1, Math.min(Math.floor(request.limit || 5), 10));
      const payload: Record<string, unknown> = {
        query: query.slice(0, 300),
        max_results: limit,
        topic: isNews ? "news" : "general",
        search_depth: "basic",
        include_answer: false,
      };
      if (isNews && (request.freshness === "day" || request.freshness === "week")) {
        payload.days = request.freshness === "day" ? 1 : 7;
      }

      const linked = createTimeoutLinkedSignal(
        request.signal,
        request.timeoutMs || TAVILY_DEFAULT_TIMEOUT_MS
      );

      try {
        const response = await fetchImpl(TAVILY_SEARCH_ENDPOINT, {
          method: "POST",
          credentials: "omit",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: linked.signal,
        });

        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            return {
              ok: false,
              providerId: TAVILY_PROVIDER_ID,
              providerLabel: "Tavily Search",
              code: "auth_error",
              message: `Tavily rejected the API key (HTTP ${response.status}).`,
              retryable: false,
              statusCode: response.status,
            };
          }
          return {
            ok: false,
            providerId: TAVILY_PROVIDER_ID,
            providerLabel: "Tavily Search",
            ...classifyHttpFailure(response.status, "Tavily Search"),
          };
        }

        const contentType = response.headers.get("content-type") || "";
        const bodyRead = await readBoundedResponseText(
          response,
          maxResponseBytes,
          linked.signal
        );
        if (!bodyRead.ok) {
          return {
            ok: false,
            providerId: TAVILY_PROVIDER_ID,
            providerLabel: "Tavily Search",
            code: bodyRead.code,
            message: bodyRead.message,
            retryable: bodyRead.code === "network_error",
          };
        }
        if (isLikelyHtmlOrChallenge(bodyRead.text, contentType)) {
          return {
            ok: false,
            providerId: TAVILY_PROVIDER_ID,
            providerLabel: "Tavily Search",
            code: "blocked",
            message: "Tavily returned an unexpected HTML response.",
            retryable: false,
          };
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyRead.text);
        } catch {
          return {
            ok: false,
            providerId: TAVILY_PROVIDER_ID,
            providerLabel: "Tavily Search",
            code: "invalid_response",
            message: "Tavily returned malformed JSON.",
            retryable: false,
          };
        }

        const retrievedAt = new Date(nowMs()).toISOString();
        const rawResults =
          isPlainObject(parsed) && Array.isArray(parsed.results)
            ? parsed.results
            : [];
        const items: NormalizedSearchItem[] = [];
        for (const entry of rawResults) {
          if (!isPlainObject(entry) || items.length >= limit) continue;
          const publishedAt =
            typeof entry.published_date === "string" && entry.published_date.trim()
              ? redactAgentText(entry.published_date.trim(), 64)
              : undefined;
          const item = buildNormalizedSearchItem({
            title: entry.title,
            url: entry.url,
            snippet: entry.content,
            source: isNews ? "Tavily News" : "Tavily Search",
            providerId: TAVILY_PROVIDER_ID,
            retrievedAt,
            publishedAt,
          });
          if (!item) continue;
          const domain = resolveHostname(item.url);
          items.push(Object.freeze({ ...item, ...(domain ? { domain } : {}) }));
        }

        return {
          ok: true,
          providerId: TAVILY_PROVIDER_ID,
          providerLabel: "Tavily Search",
          coverage: isNews ? "news" : "general_web",
          items: Object.freeze(items),
          attribution: Object.freeze({
            text: "Results via Tavily Search API",
            url: "https://tavily.com",
          }),
          creditsUsed: 1,
          credentialMode: request.apiKey || options.resolveApiKey ? "byok" : "managed",
        };
      } catch (err) {
        return {
          ok: false,
          providerId: TAVILY_PROVIDER_ID,
          providerLabel: "Tavily Search",
          ...classifyFetchError(err, request.signal, linked.didTimeout()),
        };
      } finally {
        linked.cleanup();
      }
    },
  };
}

/**
 * Exa Search API Adapter (`POST https://api.exa.ai/search`).
 *
 * Audit status (2026-12-27):
 * - Commercial SaaS API; free tier provides $10/mo credits (+signup bonus, no CC).
 * - Requires an API key (NO keyless mode).
 * - Disabled by default unless a user BYOK key or Worker secret is configured.
 * - Strong for technical documentation, research, and semantic search.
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

export const EXA_PROVIDER_ID = "exa";
export const EXA_SEARCH_ENDPOINT = "https://api.exa.ai/search";
export const EXA_DEFAULT_TIMEOUT_MS = 6_500;

export interface ExaSearchAdapterOptions {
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

export function createExaSearchAdapter(
  options: ExaSearchAdapterOptions = {}
): SearchProviderAdapter {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const nowMs = options.nowMs ?? (() => Date.now());
  const maxResponseBytes = options.maxResponseBytes ?? MAX_SEARCH_RESPONSE_BYTES;

  return {
    id: EXA_PROVIDER_ID,
    label: "Exa Search",
    coverage: "general_web",
    enabledByDefault: false,
    metadata: Object.freeze({
      defaultPriority: 30,
      supportsNews: true,
      supportsKeyless: false,
      supportsByok: true,
      allowPersistentCache: true,
      defaultTimeoutMs: EXA_DEFAULT_TIMEOUT_MS,
      defaultMaxRetries: 0,
      licenseSummary: "Exa neural Search API (API key required; commercial OK).",
      freeTierNote:
        "Includes free starter credits (~$10/mo, no credit card) subject to Exa rate limits.",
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
          providerId: EXA_PROVIDER_ID,
          providerLabel: "Exa Search",
          code: "misconfigured",
          message: "Exa requires an API key.",
          retryable: false,
        };
      }

      const query = request.query.trim();
      if (!query) {
        return {
          ok: false,
          providerId: EXA_PROVIDER_ID,
          providerLabel: "Exa Search",
          code: "invalid_response",
          message: "Exa search query cannot be empty.",
          retryable: false,
        };
      }

      const limit = Math.max(1, Math.min(Math.floor(request.limit || 5), 10));
      const payload: Record<string, unknown> = {
        query: query.slice(0, 300),
        numResults: limit,
        type: "auto",
        contents: {
          highlights: { numSentences: 2 },
        },
      };
      if (request.sources?.includes("news")) {
        payload.category = "news";
      }

      const linked = createTimeoutLinkedSignal(
        request.signal,
        request.timeoutMs || EXA_DEFAULT_TIMEOUT_MS
      );

      try {
        const response = await fetchImpl(EXA_SEARCH_ENDPOINT, {
          method: "POST",
          credentials: "omit",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "x-api-key": apiKey,
          },
          body: JSON.stringify(payload),
          signal: linked.signal,
        });

        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            return {
              ok: false,
              providerId: EXA_PROVIDER_ID,
              providerLabel: "Exa Search",
              code: "auth_error",
              message: `Exa rejected the API key (HTTP ${response.status}).`,
              retryable: false,
              statusCode: response.status,
            };
          }
          return {
            ok: false,
            providerId: EXA_PROVIDER_ID,
            providerLabel: "Exa Search",
            ...classifyHttpFailure(response.status, "Exa Search"),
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
            providerId: EXA_PROVIDER_ID,
            providerLabel: "Exa Search",
            code: bodyRead.code,
            message: bodyRead.message,
            retryable: bodyRead.code === "network_error",
          };
        }
        if (isLikelyHtmlOrChallenge(bodyRead.text, contentType)) {
          return {
            ok: false,
            providerId: EXA_PROVIDER_ID,
            providerLabel: "Exa Search",
            code: "blocked",
            message: "Exa returned an unexpected HTML response.",
            retryable: false,
          };
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyRead.text);
        } catch {
          return {
            ok: false,
            providerId: EXA_PROVIDER_ID,
            providerLabel: "Exa Search",
            code: "invalid_response",
            message: "Exa returned malformed JSON.",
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
          const highlights = Array.isArray(entry.highlights)
            ? entry.highlights.filter((h): h is string => typeof h === "string").join(" ")
            : "";
          const snippet =
            highlights || (typeof entry.text === "string" ? entry.text.slice(0, 600) : "");
          const publishedAt =
            typeof entry.publishedDate === "string" && entry.publishedDate.trim()
              ? redactAgentText(entry.publishedDate.trim(), 64)
              : undefined;
          const item = buildNormalizedSearchItem({
            title: entry.title,
            url: entry.url,
            snippet,
            source: request.sources?.includes("news") ? "Exa News" : "Exa Search",
            providerId: EXA_PROVIDER_ID,
            retrievedAt,
            publishedAt,
          });
          if (!item) continue;
          const domain = resolveHostname(item.url);
          items.push(Object.freeze({ ...item, ...(domain ? { domain } : {}) }));
        }

        return {
          ok: true,
          providerId: EXA_PROVIDER_ID,
          providerLabel: "Exa Search",
          coverage: request.sources?.includes("news") ? "news" : "general_web",
          items: Object.freeze(items),
          attribution: Object.freeze({
            text: "Results via Exa Search API",
            url: "https://exa.ai",
          }),
          creditsUsed: 1,
          credentialMode: request.apiKey || options.resolveApiKey ? "byok" : "managed",
        };
      } catch (err) {
        return {
          ok: false,
          providerId: EXA_PROVIDER_ID,
          providerLabel: "Exa Search",
          ...classifyFetchError(err, request.signal, linked.didTimeout()),
        };
      } finally {
        linked.cleanup();
      }
    },
  };
}

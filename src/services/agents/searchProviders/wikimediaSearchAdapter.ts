/**
 * Wikimedia MediaWiki Action API search adapter (Phase 3).
 *
 * Verified live (2026-12-27):
 * - Endpoint: `https://{lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=...&srlimit=...&format=json&origin=*`
 * - `en.wikipedia.org` and `bn.wikipedia.org` both return HTTP 200 with
 *   `access-control-allow-origin: *` and `application/json; charset=utf-8`.
 * - Scope: Encyclopedic / Wikipedia content only (NOT general web search).
 * - Licensing: CC BY-SA 4.0 — attribution always included.
 */

import {
  anonymousHttpsGet,
  buildNormalizedSearchItem,
  classifyHttpFailure,
  isLikelyHtmlOrChallenge,
  isPlainObject,
  normalizeLanguageCode,
  readBoundedResponseText,
} from "./httpHelpers";
import type {
  NormalizedSearchItem,
  SearchFetchFunction,
  SearchProviderAdapter,
  SearchProviderOutcome,
  SearchQueryRequest,
} from "./types";

export const WIKIMEDIA_PROVIDER_ID = "wikimedia";
export const WIKIMEDIA_PROVIDER_LABEL = "Wikipedia (Wikimedia API)";

export interface WikimediaSearchAdapterOptions {
  readonly fetchImpl?: SearchFetchFunction;
  readonly nowMs?: () => number;
  readonly maxResponseBytes?: number;
}

export function createWikimediaSearchAdapter(
  options: WikimediaSearchAdapterOptions = {}
): SearchProviderAdapter {
  const fetchImpl: SearchFetchFunction =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const nowMs = options.nowMs ?? (() => Date.now());

  return {
    id: WIKIMEDIA_PROVIDER_ID,
    label: WIKIMEDIA_PROVIDER_LABEL,
    coverage: "encyclopedic",
    enabledByDefault: true,

    async search(request: SearchQueryRequest): Promise<SearchProviderOutcome> {
      const lang = normalizeLanguageCode(request.language);
      const limit = Math.max(1, Math.min(Math.floor(request.limit), 10));
      const baseHost = `${lang}.wikipedia.org`;

      const url = new URL(`https://${baseHost}/w/api.php`);
      url.searchParams.set("action", "query");
      url.searchParams.set("list", "search");
      url.searchParams.set("srsearch", request.query);
      url.searchParams.set("srlimit", String(limit));
      url.searchParams.set("format", "json");
      url.searchParams.set("origin", "*");

      const fetchRes = await anonymousHttpsGet(
        fetchImpl,
        url.toString(),
        request.signal,
        request.timeoutMs
      );
      if (!fetchRes.ok) {
        return {
          ok: false,
          providerId: WIKIMEDIA_PROVIDER_ID,
          providerLabel: WIKIMEDIA_PROVIDER_LABEL,
          code: fetchRes.code,
          message: fetchRes.message,
          retryable: fetchRes.retryable,
        };
      }

      const response = fetchRes.response;
      if (response.status !== 200) {
        return {
          ok: false,
          providerId: WIKIMEDIA_PROVIDER_ID,
          providerLabel: WIKIMEDIA_PROVIDER_LABEL,
          ...classifyHttpFailure(response.status, WIKIMEDIA_PROVIDER_LABEL),
        };
      }

      const bodyRes = await readBoundedResponseText(
        response,
        options.maxResponseBytes,
        request.signal
      );
      if (!bodyRes.ok) {
        return {
          ok: false,
          providerId: WIKIMEDIA_PROVIDER_ID,
          providerLabel: WIKIMEDIA_PROVIDER_LABEL,
          code: bodyRes.code,
          message: bodyRes.message,
          retryable: bodyRes.code === "network_error",
        };
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (isLikelyHtmlOrChallenge(bodyRes.text, contentType)) {
        return {
          ok: false,
          providerId: WIKIMEDIA_PROVIDER_ID,
          providerLabel: WIKIMEDIA_PROVIDER_LABEL,
          code: "blocked",
          message: "Wikimedia API returned an unexpected HTML or challenge page.",
          retryable: false,
        };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyRes.text);
      } catch {
        return {
          ok: false,
          providerId: WIKIMEDIA_PROVIDER_ID,
          providerLabel: WIKIMEDIA_PROVIDER_LABEL,
          code: "invalid_response",
          message: "Wikimedia API returned malformed JSON.",
          retryable: false,
        };
      }

      if (!isPlainObject(parsed)) {
        return {
          ok: false,
          providerId: WIKIMEDIA_PROVIDER_ID,
          providerLabel: WIKIMEDIA_PROVIDER_LABEL,
          code: "invalid_response",
          message: "Wikimedia API returned an invalid response structure.",
          retryable: false,
        };
      }

      const queryObj = parsed.query;
      if (!isPlainObject(queryObj) || !Array.isArray(queryObj.search)) {
        return {
          ok: false,
          providerId: WIKIMEDIA_PROVIDER_ID,
          providerLabel: WIKIMEDIA_PROVIDER_LABEL,
          code: "invalid_response",
          message: "Wikimedia API response is missing query.search results.",
          retryable: false,
        };
      }

      const retrievedAt = new Date(nowMs()).toISOString();
      const items: NormalizedSearchItem[] = [];

      for (const rawEntry of queryObj.search) {
        if (items.length >= limit) break;
        if (!isPlainObject(rawEntry)) continue;
        const pageId = rawEntry.pageid;
        if (typeof pageId !== "number" || !Number.isInteger(pageId) || pageId <= 0) {
          continue;
        }
        // Construct canonical Wikipedia permalink directly from validated integer pageid.
        const canonicalUrl = `https://${baseHost}/?curid=${pageId}`;
        const item = buildNormalizedSearchItem({
          title: rawEntry.title,
          url: canonicalUrl,
          snippet: rawEntry.snippet,
          source: `Wikipedia (${lang.toUpperCase()})`,
          providerId: WIKIMEDIA_PROVIDER_ID,
          retrievedAt,
          publishedAt: rawEntry.timestamp,
        });
        if (item) {
          items.push(item);
        }
      }

      return {
        ok: true,
        providerId: WIKIMEDIA_PROVIDER_ID,
        providerLabel: WIKIMEDIA_PROVIDER_LABEL,
        coverage: "encyclopedic",
        items: Object.freeze(items),
        attribution: Object.freeze({
          text: `Wikipedia (${lang.toUpperCase()}) via Wikimedia API — CC BY-SA 4.0`,
          url: `https://${baseHost}/`,
        }),
      };
    },
  };
}

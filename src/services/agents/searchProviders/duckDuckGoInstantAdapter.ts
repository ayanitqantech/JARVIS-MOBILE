/**
 * DuckDuckGo Instant Answer API adapter (Phase 3).
 *
 * Verified live (2026-12-27):
 * - Endpoint: `https://api.duckduckgo.com/?q=...&format=json&no_html=1&skip_disambig=1`
 * - Returns HTTP `202` (not `200`) with `content-type: application/x-javascript`
 *   and `access-control-allow-origin: *` for valid Instant Answer JSON payloads.
 * - Scope limitation: Returns entity abstracts, official links, and related
 *   topics ONLY — frequently empty for news, current events, or general web
 *   queries. Never advertise as a comprehensive organic web search index.
 */

import {
  anonymousHttpsGet,
  buildNormalizedSearchItem,
  classifyHttpFailure,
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

export const DUCKDUCKGO_PROVIDER_ID = "duckduckgo_instant";
export const DUCKDUCKGO_PROVIDER_LABEL = "DuckDuckGo Instant Answer";

export interface DuckDuckGoInstantAdapterOptions {
  readonly fetchImpl?: SearchFetchFunction;
  readonly nowMs?: () => number;
  readonly maxResponseBytes?: number;
}

function collectTopicEntries(
  rawTopics: unknown,
  out: Array<{ firstUrl: unknown; text: unknown }>,
  depth: number,
  maxItems: number
): void {
  if (!Array.isArray(rawTopics) || depth > 2 || out.length >= maxItems) return;
  for (const entry of rawTopics) {
    if (out.length >= maxItems) break;
    if (!isPlainObject(entry)) continue;
    if (Array.isArray(entry.Topics)) {
      collectTopicEntries(entry.Topics, out, depth + 1, maxItems);
      continue;
    }
    if (typeof entry.FirstURL === "string" && typeof entry.Text === "string") {
      out.push({ firstUrl: entry.FirstURL, text: entry.Text });
    }
  }
}

function splitTopicTitleAndSnippet(rawText: unknown): {
  readonly title: string;
  readonly snippet: string;
} {
  if (typeof rawText !== "string") return { title: "", snippet: "" };
  const idx = rawText.indexOf(" - ");
  if (idx > 0 && idx <= 120) {
    return {
      title: rawText.slice(0, idx).trim(),
      snippet: rawText.slice(idx + 3).trim(),
    };
  }
  return {
    title: rawText.slice(0, 80).trim(),
    snippet: rawText.trim(),
  };
}

export function createDuckDuckGoInstantAdapter(
  options: DuckDuckGoInstantAdapterOptions = {}
): SearchProviderAdapter {
  const fetchImpl: SearchFetchFunction =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const nowMs = options.nowMs ?? (() => Date.now());

  return {
    id: DUCKDUCKGO_PROVIDER_ID,
    label: DUCKDUCKGO_PROVIDER_LABEL,
    coverage: "instant_answer",
    enabledByDefault: true,

    async search(request: SearchQueryRequest): Promise<SearchProviderOutcome> {
      const limit = Math.max(1, Math.min(Math.floor(request.limit), 10));

      const url = new URL("https://api.duckduckgo.com/");
      url.searchParams.set("q", request.query);
      url.searchParams.set("format", "json");
      url.searchParams.set("no_html", "1");
      url.searchParams.set("skip_disambig", "1");

      const fetchRes = await anonymousHttpsGet(
        fetchImpl,
        url.toString(),
        request.signal,
        request.timeoutMs
      );
      if (!fetchRes.ok) {
        return {
          ok: false,
          providerId: DUCKDUCKGO_PROVIDER_ID,
          providerLabel: DUCKDUCKGO_PROVIDER_LABEL,
          code: fetchRes.code,
          message: fetchRes.message,
          retryable: fetchRes.retryable,
        };
      }

      const response = fetchRes.response;
      // Verified live: api.duckduckgo.com returns HTTP 202 for valid Instant Answer JSON.
      if (response.status !== 200 && response.status !== 202) {
        return {
          ok: false,
          providerId: DUCKDUCKGO_PROVIDER_ID,
          providerLabel: DUCKDUCKGO_PROVIDER_LABEL,
          ...classifyHttpFailure(response.status, DUCKDUCKGO_PROVIDER_LABEL),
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
          providerId: DUCKDUCKGO_PROVIDER_ID,
          providerLabel: DUCKDUCKGO_PROVIDER_LABEL,
          code: bodyRes.code,
          message: bodyRes.message,
          retryable: bodyRes.code === "network_error",
        };
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (isLikelyHtmlOrChallenge(bodyRes.text, contentType)) {
        return {
          ok: false,
          providerId: DUCKDUCKGO_PROVIDER_ID,
          providerLabel: DUCKDUCKGO_PROVIDER_LABEL,
          code: "blocked",
          message:
            "DuckDuckGo Instant Answer returned an HTML or bot-challenge page instead of JSON.",
          retryable: false,
          statusCode: response.status,
        };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyRes.text);
      } catch {
        return {
          ok: false,
          providerId: DUCKDUCKGO_PROVIDER_ID,
          providerLabel: DUCKDUCKGO_PROVIDER_LABEL,
          code: "invalid_response",
          message: "DuckDuckGo Instant Answer returned malformed JSON.",
          retryable: false,
          statusCode: response.status,
        };
      }

      if (!isPlainObject(parsed)) {
        return {
          ok: false,
          providerId: DUCKDUCKGO_PROVIDER_ID,
          providerLabel: DUCKDUCKGO_PROVIDER_LABEL,
          code: "invalid_response",
          message: "DuckDuckGo Instant Answer returned an invalid response structure.",
          retryable: false,
        };
      }

      const retrievedAt = new Date(nowMs()).toISOString();
      const items: NormalizedSearchItem[] = [];

      // 1. Primary Instant Answer Abstract
      const abstractUrl =
        typeof parsed.AbstractURL === "string" ? parsed.AbstractURL : "";
      const abstractText =
        typeof parsed.AbstractText === "string" ? parsed.AbstractText : "";
      const heading =
        typeof parsed.Heading === "string" ? parsed.Heading : request.query;
      const abstractSource =
        typeof parsed.AbstractSource === "string" && parsed.AbstractSource.trim()
          ? `DuckDuckGo (${parsed.AbstractSource.trim()})`
          : DUCKDUCKGO_PROVIDER_LABEL;

      if (abstractUrl && abstractText) {
        const abstractItem = buildNormalizedSearchItem({
          title: heading,
          url: abstractUrl,
          snippet: abstractText,
          source: abstractSource,
          providerId: DUCKDUCKGO_PROVIDER_ID,
          retrievedAt,
        });
        if (abstractItem) items.push(abstractItem);
      }

      // 2. Direct official/answer links
      if (items.length < limit && Array.isArray(parsed.Results)) {
        for (const rawResult of parsed.Results) {
          if (items.length >= limit) break;
          if (!isPlainObject(rawResult)) continue;
          const item = buildNormalizedSearchItem({
            title: rawResult.Text || heading,
            url: rawResult.FirstURL,
            snippet:
              typeof rawResult.Text === "string"
                ? rawResult.Text
                : `${heading} reference link.`,
            source: DUCKDUCKGO_PROVIDER_LABEL,
            providerId: DUCKDUCKGO_PROVIDER_ID,
            retrievedAt,
          });
          if (item) items.push(item);
        }
      }

      // 3. RelatedTopics (handles nested Topics arrays up to depth 2)
      if (items.length < limit && Array.isArray(parsed.RelatedTopics)) {
        const rawTopics: Array<{ firstUrl: unknown; text: unknown }> = [];
        collectTopicEntries(parsed.RelatedTopics, rawTopics, 0, limit * 2);
        for (const topic of rawTopics) {
          if (items.length >= limit) break;
          const { title, snippet } = splitTopicTitleAndSnippet(topic.text);
          const item = buildNormalizedSearchItem({
            title,
            url: topic.firstUrl,
            snippet,
            source: DUCKDUCKGO_PROVIDER_LABEL,
            providerId: DUCKDUCKGO_PROVIDER_ID,
            retrievedAt,
          });
          if (item) items.push(item);
        }
      }

      return {
        ok: true,
        providerId: DUCKDUCKGO_PROVIDER_ID,
        providerLabel: DUCKDUCKGO_PROVIDER_LABEL,
        coverage: "instant_answer",
        items: Object.freeze(items),
        attribution: Object.freeze({
          text: "Instant Answer results by DuckDuckGo",
          url: "https://duckduckgo.com/",
        }),
      };
    },
  };
}

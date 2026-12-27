/**
 * Optional user-configured SearXNG JSON search adapter (Phase 3).
 *
 * Security & policy design:
 * - DISABLED by default — zero hardcoded public SearXNG instances.
 * - Requires an explicit user-supplied HTTPS URL validated against loopback,
 *   private LAN, link-local, and embedded-credential checks.
 * - Queries are sent anonymously (`credentials: "omit"`, no uid or API keys).
 * - Handles disabled JSON format (HTML response), 403/429 blocks, CAPTCHAs,
 *   oversized bodies, malformed JSON, timeouts, and cancellation gracefully.
 */

import {
  anonymousHttpsGet,
  buildNormalizedSearchItem,
  classifyHttpFailure,
  isLikelyHtmlOrChallenge,
  isPlainObject,
  normalizeLanguageCode,
  readBoundedResponseText,
  validateCustomHttpsEndpoint,
} from "./httpHelpers";
import type {
  NormalizedSearchItem,
  SearchFetchFunction,
  SearchProviderAdapter,
  SearchProviderOutcome,
  SearchQueryRequest,
} from "./types";

export const CUSTOM_SEARXNG_PROVIDER_ID = "custom_searxng";
export const CUSTOM_SEARXNG_PROVIDER_LABEL = "Custom SearXNG Instance";

export interface CustomSearxngAdapterOptions {
  readonly instanceUrl: string;
  readonly fetchImpl?: SearchFetchFunction;
  readonly nowMs?: () => number;
  readonly maxResponseBytes?: number;
}

export function createCustomSearxngAdapter(
  options: CustomSearxngAdapterOptions
): SearchProviderAdapter {
  const fetchImpl: SearchFetchFunction =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const nowMs = options.nowMs ?? (() => Date.now());
  const validatedBaseUrl = validateCustomHttpsEndpoint(options.instanceUrl);

  return {
    id: CUSTOM_SEARXNG_PROVIDER_ID,
    label: CUSTOM_SEARXNG_PROVIDER_LABEL,
    coverage: "metasearch",
    enabledByDefault: false,

    async search(request: SearchQueryRequest): Promise<SearchProviderOutcome> {
      if (!validatedBaseUrl) {
        return {
          ok: false,
          providerId: CUSTOM_SEARXNG_PROVIDER_ID,
          providerLabel: CUSTOM_SEARXNG_PROVIDER_LABEL,
          code: "misconfigured",
          message:
            "Custom SearXNG URL must be a valid public HTTPS endpoint without credentials or private host addresses.",
          retryable: false,
        };
      }

      const limit = Math.max(1, Math.min(Math.floor(request.limit), 10));
      const lang = normalizeLanguageCode(request.language);

      const base = new URL(validatedBaseUrl);
      const normalizedPath = base.pathname.replace(/\/+$/, "");
      base.pathname = normalizedPath.endsWith("/search")
        ? normalizedPath
        : `${normalizedPath}/search`;
      base.search = "";
      base.searchParams.set("q", request.query);
      base.searchParams.set("format", "json");
      base.searchParams.set("language", lang);

      const hostLabel = base.hostname;
      const fetchRes = await anonymousHttpsGet(
        fetchImpl,
        base.toString(),
        request.signal,
        request.timeoutMs
      );
      if (!fetchRes.ok) {
        return {
          ok: false,
          providerId: CUSTOM_SEARXNG_PROVIDER_ID,
          providerLabel: CUSTOM_SEARXNG_PROVIDER_LABEL,
          code: fetchRes.code,
          message: fetchRes.message,
          retryable: fetchRes.retryable,
        };
      }

      const response = fetchRes.response;
      if (response.status !== 200) {
        return {
          ok: false,
          providerId: CUSTOM_SEARXNG_PROVIDER_ID,
          providerLabel: CUSTOM_SEARXNG_PROVIDER_LABEL,
          ...classifyHttpFailure(response.status, CUSTOM_SEARXNG_PROVIDER_LABEL),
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
          providerId: CUSTOM_SEARXNG_PROVIDER_ID,
          providerLabel: CUSTOM_SEARXNG_PROVIDER_LABEL,
          code: bodyRes.code,
          message: bodyRes.message,
          retryable: bodyRes.code === "network_error",
        };
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (isLikelyHtmlOrChallenge(bodyRes.text, contentType)) {
        return {
          ok: false,
          providerId: CUSTOM_SEARXNG_PROVIDER_ID,
          providerLabel: CUSTOM_SEARXNG_PROVIDER_LABEL,
          code: "blocked",
          message:
            "Custom SearXNG instance returned HTML instead of JSON (JSON format may be disabled or blocked by a challenge).",
          retryable: false,
        };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyRes.text);
      } catch {
        return {
          ok: false,
          providerId: CUSTOM_SEARXNG_PROVIDER_ID,
          providerLabel: CUSTOM_SEARXNG_PROVIDER_LABEL,
          code: "invalid_response",
          message: "Custom SearXNG instance returned malformed JSON.",
          retryable: false,
        };
      }

      if (!isPlainObject(parsed) || !Array.isArray(parsed.results)) {
        return {
          ok: false,
          providerId: CUSTOM_SEARXNG_PROVIDER_ID,
          providerLabel: CUSTOM_SEARXNG_PROVIDER_LABEL,
          code: "invalid_response",
          message: "Custom SearXNG response is missing a results array.",
          retryable: false,
        };
      }

      const retrievedAt = new Date(nowMs()).toISOString();
      const items: NormalizedSearchItem[] = [];

      for (const rawEntry of parsed.results) {
        if (items.length >= limit) break;
        if (!isPlainObject(rawEntry)) continue;
        const engineName =
          typeof rawEntry.engine === "string" && rawEntry.engine.trim()
            ? `SearXNG (${rawEntry.engine.trim()})`
            : `SearXNG (${hostLabel})`;
        const item = buildNormalizedSearchItem({
          title: rawEntry.title,
          url: rawEntry.url,
          snippet: rawEntry.content ?? rawEntry.snippet ?? "",
          source: engineName,
          providerId: CUSTOM_SEARXNG_PROVIDER_ID,
          retrievedAt,
          publishedAt: rawEntry.publishedDate,
        });
        if (item) items.push(item);
      }

      return {
        ok: true,
        providerId: CUSTOM_SEARXNG_PROVIDER_ID,
        providerLabel: CUSTOM_SEARXNG_PROVIDER_LABEL,
        coverage: "metasearch",
        items: Object.freeze(items),
        attribution: Object.freeze({
          text: `Results via user-configured SearXNG (${hostLabel})`,
          url: `https://${hostLabel}/`,
        }),
      };
    },
  };
}

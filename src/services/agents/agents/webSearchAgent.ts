/**
 * Web Search Agent for the JARVIS Mobile Agent Ecosystem (Phase 3).
 *
 * Uses pluggable keyless/opt-in `SearchProviderAdapter` modules routed through
 * the existing Phase 1 Registry & Phase 2 Central Agent Orchestrator.
 *
 * Verified honest capabilities (2026-12-27):
 * - Default providers (`wikimedia`, `duckduckgo_instant`) provide encyclopedic
 *   and instant-answer lookups over CORS-friendly HTTPS APIs with zero API key.
 * - They are NOT a comprehensive organic general web search index. When queries
 *   for breaking news or niche sites return empty results, the Agent states this
 *   honestly instead of fabricating links.
 * - Optional `custom_searxng` is disabled by default and requires an explicit
 *   user-supplied public HTTPS URL.
 * - All external content is marked `untrustedExternalContent: true` so the
 *   Orchestrator / Result Formatter wraps it in prompt-injection fences.
 */

import type { AgentRegistry } from "../agentRegistry";
import { buildAgentErrorResult, redactAgentText } from "../resultFormatter";
import type {
  AgentAttribution,
  AgentDefinition,
  AgentErrorCode,
  AgentExecutionStatus,
  AgentResult,
  AgentSourceItem,
  PublicAgentDescriptor,
} from "../types";
import {
  CUSTOM_SEARXNG_PROVIDER_ID,
  createCustomSearxngAdapter,
} from "../searchProviders/customSearxngAdapter";
import {
  DUCKDUCKGO_PROVIDER_ID,
  createDuckDuckGoInstantAdapter,
} from "../searchProviders/duckDuckGoInstantAdapter";
import {
  deduplicateSearchItems,
  resolveSearchLanguage,
} from "../searchProviders/httpHelpers";
import type {
  NormalizedSearchItem,
  SearchFetchFunction,
  SearchProviderAdapter,
  SearchProviderOutcome,
} from "../searchProviders/types";
import {
  WIKIMEDIA_PROVIDER_ID,
  createWikimediaSearchAdapter,
} from "../searchProviders/wikimediaSearchAdapter";

export const WEB_SEARCH_AGENT_ID = "net.web_search";
export const WEB_SEARCH_DEFAULT_LIMIT = 5;
export const WEB_SEARCH_MAX_LIMIT = 10;
export const WEB_SEARCH_TIMEOUT_MS = 10_000;
export const WEB_SEARCH_CACHE_TTL_MS = 10 * 60 * 1_000; // 10 minutes
const PER_PROVIDER_TIMEOUT_MS = 6_000;

const ALLOWED_PROVIDER_IDS = [
  WIKIMEDIA_PROVIDER_ID,
  DUCKDUCKGO_PROVIDER_ID,
  CUSTOM_SEARXNG_PROVIDER_ID,
] as const;

export interface WebSearchAgentOptions {
  /** Custom adapter list (primarily for testing or future BYOK adapters). */
  readonly adapters?: readonly SearchProviderAdapter[];
  /** Optional user-configured HTTPS SearXNG instance URL (disabled when omitted). */
  readonly customSearxngUrl?: string;
  /** Optional injectable fetch implementation for deterministic tests. */
  readonly fetchImpl?: SearchFetchFunction;
  /** Optional injectable clock for deterministic tests. */
  readonly nowMs?: () => number;
  /** Optional per-provider response byte ceiling (defaults to 512 KiB). */
  readonly maxResponseBytes?: number;
  /** Optional per-provider timeout cap in ms (defaults to 6000 ms). */
  readonly perProviderTimeoutMs?: number;
  /** Optional initial enabled state (defaults to true). */
  readonly enabled?: boolean;
  /** Optional cache TTL override in ms (defaults to 10 minutes). */
  readonly cacheTtlMs?: number;
}

export interface WebSearchResultData extends Record<string, unknown> {
  readonly query: string;
  readonly language: string;
  readonly limit: number;
  readonly totalResults: number;
  readonly isGeneralWebIndex: boolean;
  readonly coverage:
    | "encyclopedic"
    | "instant_answer"
    | "encyclopedic_and_instant_answer"
    | "metasearch"
    | "mixed"
    | "none";
  readonly coverageNotice: string;
  readonly retrievedAt: string;
  readonly items: readonly NormalizedSearchItem[];
  readonly providersQueried: readonly string[];
  readonly providersSucceeded: readonly string[];
  readonly providersFailed: readonly {
    readonly providerId: string;
    readonly code: string;
    readonly message: string;
  }[];
}

function buildDefaultAdapters(
  options: WebSearchAgentOptions
): readonly SearchProviderAdapter[] {
  if (options.adapters) {
    return options.adapters;
  }

  const adapters: SearchProviderAdapter[] = [
    createWikimediaSearchAdapter({
      fetchImpl: options.fetchImpl,
      nowMs: options.nowMs,
      maxResponseBytes: options.maxResponseBytes,
    }),
    createDuckDuckGoInstantAdapter({
      fetchImpl: options.fetchImpl,
      nowMs: options.nowMs,
      maxResponseBytes: options.maxResponseBytes,
    }),
  ];

  if (options.customSearxngUrl && options.customSearxngUrl.trim().length > 0) {
    adapters.push(
      createCustomSearxngAdapter({
        instanceUrl: options.customSearxngUrl,
        fetchImpl: options.fetchImpl,
        nowMs: options.nowMs,
        maxResponseBytes: options.maxResponseBytes,
      })
    );
  }

  return adapters;
}

function resolveRequestedAdapters(
  allAdapters: readonly SearchProviderAdapter[],
  requestedIds: readonly string[] | undefined
): readonly SearchProviderAdapter[] {
  if (!requestedIds || requestedIds.length === 0) {
    return allAdapters;
  }
  const byId = new Map(allAdapters.map((adapter) => [adapter.id, adapter]));
  const selected: SearchProviderAdapter[] = [];
  const seen = new Set<string>();
  for (const id of requestedIds) {
    if (seen.has(id)) continue;
    const adapter = byId.get(id);
    if (adapter) {
      seen.add(id);
      selected.push(adapter);
    }
  }
  return selected;
}

function determineCoverage(
  successfulOutcomes: readonly Extract<SearchProviderOutcome, { ok: true }>[]
): {
  readonly coverage: WebSearchResultData["coverage"];
  readonly isGeneralWebIndex: boolean;
  readonly coverageNotice: string;
} {
  const withItems = successfulOutcomes.filter((o) => o.items.length > 0);
  if (withItems.length === 0) {
    return {
      coverage: "none",
      isGeneralWebIndex: false,
      coverageNotice:
        "Default keyless sources (Wikimedia API and DuckDuckGo Instant Answer) cover encyclopedic and entity lookups, not real-time general web search.",
    };
  }

  const kinds = new Set(withItems.map((o) => o.coverage));
  const hasMetasearch = kinds.has("metasearch");
  const hasEncyclopedic = kinds.has("encyclopedic");
  const hasInstant = kinds.has("instant_answer");

  if (hasMetasearch && kinds.size === 1) {
    return {
      coverage: "metasearch",
      isGeneralWebIndex: true,
      coverageNotice:
        "Results retrieved via your configured external SearXNG instance.",
    };
  }
  if (hasMetasearch) {
    return {
      coverage: "mixed",
      isGeneralWebIndex: true,
      coverageNotice:
        "Combined results from your configured SearXNG instance and keyless encyclopedic/instant-answer sources.",
    };
  }
  if (hasEncyclopedic && hasInstant) {
    return {
      coverage: "encyclopedic_and_instant_answer",
      isGeneralWebIndex: false,
      coverageNotice:
        "Results come from Wikimedia encyclopedic search and DuckDuckGo Instant Answer (not a full general web index).",
    };
  }
  if (hasEncyclopedic) {
    return {
      coverage: "encyclopedic",
      isGeneralWebIndex: false,
      coverageNotice:
        "Results come from Wikimedia encyclopedic search (not a full general web index).",
    };
  }
  return {
    coverage: "instant_answer",
    isGeneralWebIndex: false,
    coverageNotice:
      "Results come from DuckDuckGo Instant Answer summaries (not a full general web index).",
  };
}

function buildAttribution(
  successfulOutcomes: readonly Extract<SearchProviderOutcome, { ok: true }>[]
): AgentAttribution | undefined {
  const attrs = successfulOutcomes
    .filter((o) => o.items.length > 0 && o.attribution)
    .map((o) => o.attribution!);
  if (attrs.length === 0) return undefined;
  if (attrs.length === 1) return attrs[0];
  return Object.freeze({
    text: attrs.map((a) => a.text).join(" · "),
    ...(attrs[0].url ? { url: attrs[0].url } : {}),
  });
}

function buildSummaryText(
  query: string,
  items: readonly NormalizedSearchItem[],
  coverageNotice: string,
  failedCount: number
): string {
  const safeQuery = redactAgentText(query, 120);
  if (items.length === 0) {
    const failNote =
      failedCount > 0
        ? ` (${failedCount} provider${failedCount === 1 ? "" : "s"} unavailable.)`
        : "";
    return `No matching results found for "${safeQuery}". ${coverageNotice}${failNote}`;
  }

  const lines: string[] = [
    `Found ${items.length} result${items.length === 1 ? "" : "s"} for "${safeQuery}":`,
  ];
  for (const item of items) {
    const snippetPreview = item.snippet ? ` — ${item.snippet}` : "";
    lines.push(`- ${item.title} (${item.source})${snippetPreview}`);
  }
  if (failedCount > 0) {
    lines.push(
      `Note: ${failedCount} search provider${failedCount === 1 ? " was" : "s were"} temporarily unavailable.`
    );
  }
  return lines.join("\n");
}

function mapAggregateFailure(
  failedOutcomes: readonly Extract<SearchProviderOutcome, { ok: false }>[]
): {
  readonly status: AgentExecutionStatus;
  readonly code: AgentErrorCode;
  readonly retryable: boolean;
  readonly userMessage: string;
} {
  if (failedOutcomes.every((f) => f.code === "aborted")) {
    return {
      status: "failed",
      code: "execution_error",
      retryable: false,
      userMessage: "Web search was cancelled.",
    };
  }
  if (failedOutcomes.some((f) => f.code === "rate_limited")) {
    return {
      status: "rate_limited",
      code: "rate_limited",
      retryable: true,
      userMessage:
        "Search providers are currently rate-limiting requests. Please try again shortly.",
    };
  }
  if (failedOutcomes.some((f) => f.code === "timeout")) {
    return {
      status: "timed_out",
      code: "timeout",
      retryable: true,
      userMessage: "Web search timed out before any provider responded.",
    };
  }
  const detail = failedOutcomes
    .map((f) => `${f.providerLabel}: ${f.message}`)
    .join(" ");
  return {
    status: "failed",
    code: "execution_error",
    retryable: failedOutcomes.some((f) => f.retryable),
    userMessage:
      redactAgentText(detail, 320) ||
      "Unable to retrieve search results right now.",
  };
}

export function createWebSearchAgent(
  options: WebSearchAgentOptions = {}
): AgentDefinition {
  const allAdapters = buildDefaultAdapters(options);
  const nowMs = options.nowMs ?? (() => Date.now());
  const perProviderTimeoutMs =
    typeof options.perProviderTimeoutMs === "number" &&
    Number.isInteger(options.perProviderTimeoutMs) &&
    options.perProviderTimeoutMs >= 100 &&
    options.perProviderTimeoutMs <= WEB_SEARCH_TIMEOUT_MS
      ? options.perProviderTimeoutMs
      : PER_PROVIDER_TIMEOUT_MS;
  const cacheTtlMs =
    typeof options.cacheTtlMs === "number" &&
    Number.isInteger(options.cacheTtlMs) &&
    options.cacheTtlMs >= 0
      ? options.cacheTtlMs
      : WEB_SEARCH_CACHE_TTL_MS;

  return {
    metadata: {
      id: WEB_SEARCH_AGENT_ID,
      name: "Web Search",
      version: "1.0.0",
      description:
        "Searches Wikimedia (encyclopedic facts) and DuckDuckGo Instant Answer summaries (plus an optional user-configured SearXNG instance). Not a full real-time general web index.",
      capabilities: ["web_search", "fact_lookup", "encyclopedic_search"],
      requiresNetwork: true,
    },
    permissionPolicy: {
      permissions: ["network"],
      requiresConfirmation: false,
    },
    config: {
      enabled: options.enabled ?? true,
      timeoutMs: WEB_SEARCH_TIMEOUT_MS,
      maxRetries: 1,
      cache: {
        enabled: cacheTtlMs > 0,
        ttlMs: cacheTtlMs,
        maxEntries: 100,
      },
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          required: true,
          minLength: 1,
          maxLength: 300,
          description: "Search query text (1 to 300 characters).",
        },
        limit: {
          type: "number",
          integer: true,
          min: 1,
          max: WEB_SEARCH_MAX_LIMIT,
          description: "Maximum number of normalized results to return (1–10).",
        },
        language: {
          type: "string",
          minLength: 2,
          maxLength: 64,
          pattern: /^(?:bilingual|[a-z]{2,3}(?:[-_][a-z0-9]{1,8})*)$/i,
          description:
            "Optional BCP-47 language/locale tag (e.g., en, bn, bn-BD, en-US, bn-BD-u-nu-latn) or bilingual.",
        },
        providers: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          items: {
            type: "string",
            enum: ALLOWED_PROVIDER_IDS,
          },
          description: "Optional allowlist of configured search providers to query.",
        },
      },
    },
    outputSchema: {
      kind: "web_search",
      version: 1,
    },

    async execute(input, context): Promise<AgentResult<WebSearchResultData>> {
      const startMs = nowMs();
      const rawQuery = String(input.query ?? "").trim();
      if (!rawQuery) {
        return buildAgentErrorResult({
          agentId: WEB_SEARCH_AGENT_ID,
          status: "failed",
          code: "invalid_input",
          userMessage: "Search query cannot be empty.",
          retryable: false,
          latencyMs: nowMs() - startMs,
        }) as AgentResult<WebSearchResultData>;
      }

      if (!context.isOnline) {
        return buildAgentErrorResult({
          agentId: WEB_SEARCH_AGENT_ID,
          status: "offline",
          code: "offline",
          userMessage: "Web search requires an internet connection.",
          retryable: true,
          latencyMs: nowMs() - startMs,
        }) as AgentResult<WebSearchResultData>;
      }

      const limit =
        typeof input.limit === "number" && Number.isInteger(input.limit)
          ? Math.max(1, Math.min(input.limit, WEB_SEARCH_MAX_LIMIT))
          : WEB_SEARCH_DEFAULT_LIMIT;
      const rawLanguageInput =
        typeof input.language === "string" && input.language.trim().length > 0
          ? input.language
          : context.locale;
      const language = resolveSearchLanguage(rawLanguageInput, rawQuery);
      const requestedProviders = Array.isArray(input.providers)
        ? (input.providers as readonly string[])
        : undefined;

      const selectedAdapters = resolveRequestedAdapters(
        allAdapters,
        requestedProviders
      );
      if (selectedAdapters.length === 0) {
        return buildAgentErrorResult({
          agentId: WEB_SEARCH_AGENT_ID,
          status: "failed",
          code: "unsupported",
          userMessage:
            "None of the requested search providers are currently configured.",
          retryable: false,
          latencyMs: nowMs() - startMs,
        }) as AgentResult<WebSearchResultData>;
      }

      const providersQueried: string[] = [];
      const successfulOutcomes: Extract<SearchProviderOutcome, { ok: true }>[] = [];
      const failedOutcomes: Extract<SearchProviderOutcome, { ok: false }>[] = [];
      const collectedItems: NormalizedSearchItem[] = [];

      for (const adapter of selectedAdapters) {
        if (context.signal.aborted) {
          return buildAgentErrorResult({
            agentId: WEB_SEARCH_AGENT_ID,
            status: "failed",
            code: "execution_error",
            userMessage: "Web search was cancelled.",
            retryable: false,
            latencyMs: nowMs() - startMs,
          }) as AgentResult<WebSearchResultData>;
        }

        // Skip additional default adapters only when caller did NOT explicitly list them
        // and we already have enough unique results.
        if (
          (!requestedProviders || requestedProviders.length === 0) &&
          deduplicateSearchItems(collectedItems, limit).length >= limit
        ) {
          break;
        }

        providersQueried.push(adapter.id);
        const outcome = await adapter.search({
          query: rawQuery,
          limit,
          language,
          signal: context.signal,
          timeoutMs: perProviderTimeoutMs,
        });

        if (outcome.ok) {
          successfulOutcomes.push(outcome);
          collectedItems.push(...outcome.items);
        } else {
          failedOutcomes.push(outcome);
          if (outcome.code === "aborted" && context.signal.aborted) {
            return buildAgentErrorResult({
              agentId: WEB_SEARCH_AGENT_ID,
              status: "failed",
              code: "execution_error",
              userMessage: "Web search was cancelled.",
              retryable: false,
              latencyMs: nowMs() - startMs,
            }) as AgentResult<WebSearchResultData>;
          }
        }
      }

      if (successfulOutcomes.length === 0 && failedOutcomes.length > 0) {
        const failure = mapAggregateFailure(failedOutcomes);
        return buildAgentErrorResult({
          agentId: WEB_SEARCH_AGENT_ID,
          status: failure.status,
          code: failure.code,
          userMessage: failure.userMessage,
          retryable: failure.retryable,
          latencyMs: nowMs() - startMs,
        }) as AgentResult<WebSearchResultData>;
      }

      const finalItems = deduplicateSearchItems(collectedItems, limit);
      const { coverage, isGeneralWebIndex, coverageNotice } =
        determineCoverage(successfulOutcomes);
      const attribution = buildAttribution(successfulOutcomes);
      const retrievedAt = new Date(nowMs()).toISOString();

      const sources: readonly AgentSourceItem[] = Object.freeze(
        finalItems.map((item) =>
          Object.freeze({
            title: item.title,
            url: item.url,
            snippet: item.snippet,
            source: item.source,
            ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
          })
        )
      );

      const data: WebSearchResultData = Object.freeze({
        query: rawQuery,
        language,
        limit,
        totalResults: finalItems.length,
        isGeneralWebIndex,
        coverage,
        coverageNotice,
        retrievedAt,
        items: finalItems,
        providersQueried: Object.freeze(providersQueried),
        providersSucceeded: Object.freeze(
          successfulOutcomes.map((o) => o.providerId)
        ),
        providersFailed: Object.freeze(
          failedOutcomes.map((f) =>
            Object.freeze({
              providerId: f.providerId,
              code: f.code,
              message: redactAgentText(f.message, 160),
            })
          )
        ),
      });

      return Object.freeze({
        ok: true,
        agentId: WEB_SEARCH_AGENT_ID,
        status: "succeeded",
        kind: "web_search",
        summaryText: buildSummaryText(
          rawQuery,
          finalItems,
          coverageNotice,
          failedOutcomes.length
        ),
        data,
        ...(sources.length > 0 ? { sources } : {}),
        ...(attribution ? { attribution } : {}),
        // External search results are ALWAYS untrusted data.
        untrustedExternalContent: true,
        latencyMs: Math.max(0, Math.round(nowMs() - startMs)),
      });
    },
  };
}

export function registerWebSearchAgent(
  registry: AgentRegistry,
  options?: WebSearchAgentOptions
): PublicAgentDescriptor {
  return registry.register(createWebSearchAgent(options));
}

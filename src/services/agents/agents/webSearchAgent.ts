/**
 * Web Search Agent for the JARVIS External Knowledge & Agent Ecosystem.
 *
 * Uses a provider-independent `SearchProviderRegistry` supporting 6 built-in
 * adapters without modifying the Agent Orchestrator:
 * 1. `firecrawl` (priority 10 — Firecrawl Search API v2; keyless or secret/BYOK)
 * 2. `tavily` (priority 20 — opt-in, requires API key)
 * 3. `exa` (priority 30 — opt-in, requires API key)
 * 4. `custom_searxng` (priority 40 — opt-in, requires user HTTPS URL)
 * 5. `wikimedia` (priority 50 — active fallback, keyless encyclopedic/Bengali)
 * 6. `duckduckgo_instant` (priority 60 — active fallback, keyless instant answers)
 *
 * Invariants:
 * - One user search request counts as ONE logical user search even when
 *   failover queries multiple providers internally.
 * - Per-provider API consumption is tracked separately in the registry.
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
  EXA_PROVIDER_ID,
  createExaSearchAdapter,
} from "../searchProviders/exaSearchAdapter";
import {
  FIRECRAWL_PROVIDER_ID,
  createFirecrawlSearchAdapter,
} from "../searchProviders/firecrawlSearchAdapter";
import { resolveSearchLanguage } from "../searchProviders/httpHelpers";
import {
  SearchProviderRegistry,
  deduplicateAcrossProviders,
  type SearchProviderRegistryEntry,
} from "../searchProviders/searchProviderRegistry";
import {
  TAVILY_PROVIDER_ID,
  createTavilySearchAdapter,
} from "../searchProviders/tavilySearchAdapter";
import type {
  NormalizedSearchItem,
  SearchFetchFunction,
  SearchProviderAdapter,
  SearchProviderConsumptionStats,
  SearchProviderOutcome,
  SearchSourceKind,
} from "../searchProviders/types";
import {
  WIKIMEDIA_PROVIDER_ID,
  createWikimediaSearchAdapter,
} from "../searchProviders/wikimediaSearchAdapter";

export const WEB_SEARCH_AGENT_ID = "net.web_search";
export const WEB_SEARCH_DEFAULT_LIMIT = 5;
export const WEB_SEARCH_MAX_LIMIT = 10;
export const WEB_SEARCH_TIMEOUT_MS = 12_000;
export const WEB_SEARCH_CACHE_TTL_MS = 10 * 60 * 1_000; // 10 minutes
const PER_PROVIDER_TIMEOUT_MS = 6_000;

export const ALLOWED_PROVIDER_IDS = [
  FIRECRAWL_PROVIDER_ID,
  TAVILY_PROVIDER_ID,
  EXA_PROVIDER_ID,
  CUSTOM_SEARXNG_PROVIDER_ID,
  WIKIMEDIA_PROVIDER_ID,
  DUCKDUCKGO_PROVIDER_ID,
] as const;

export interface WebSearchAgentOptions {
  /** Optional custom `SearchProviderRegistry` for full priority/failover control. */
  readonly providerRegistry?: SearchProviderRegistry;
  /** Custom adapter list (primarily for testing or future BYOK adapters). */
  readonly adapters?: readonly SearchProviderAdapter[];
  /** Explicitly enable/disable Firecrawl adapter (defaults to true unless legacy `fetchImpl` mock is supplied alone). */
  readonly enableFirecrawl?: boolean;
  /** Optional per-provider BYOK key resolver (never stored or logged). */
  readonly resolveProviderApiKey?: (
    providerId: string
  ) => string | undefined | Promise<string | undefined>;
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
    | "general_web"
    | "news"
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
  readonly providerConsumption?: readonly SearchProviderConsumptionStats[];
}

export function createDefaultSearchProviderRegistry(
  options: WebSearchAgentOptions = {}
): SearchProviderRegistry {
  const registry = new SearchProviderRegistry();
  if (options.adapters) {
    options.adapters.forEach((adapter, idx) => {
      registry.register(adapter, {
        enabled: true,
        priority: adapter.metadata?.defaultPriority ?? (idx + 1) * 10,
      });
    });
    return registry;
  }

  const enableFirecrawl =
    options.enableFirecrawl ?? options.fetchImpl === undefined;

  if (enableFirecrawl) {
    registry.register(
      createFirecrawlSearchAdapter({
        fetchImpl: options.fetchImpl,
        nowMs: options.nowMs,
        maxResponseBytes: options.maxResponseBytes,
        resolveApiKey: options.resolveProviderApiKey
          ? () => options.resolveProviderApiKey!(FIRECRAWL_PROVIDER_ID)
          : undefined,
      }),
      { enabled: true, priority: 10 }
    );
  }

  registry.register(
    createTavilySearchAdapter({
      fetchImpl: options.fetchImpl,
      nowMs: options.nowMs,
      maxResponseBytes: options.maxResponseBytes,
      resolveApiKey: options.resolveProviderApiKey
        ? () => options.resolveProviderApiKey!(TAVILY_PROVIDER_ID)
        : undefined,
    }),
    { enabled: false, priority: 20 }
  );

  registry.register(
    createExaSearchAdapter({
      fetchImpl: options.fetchImpl,
      nowMs: options.nowMs,
      maxResponseBytes: options.maxResponseBytes,
      resolveApiKey: options.resolveProviderApiKey
        ? () => options.resolveProviderApiKey!(EXA_PROVIDER_ID)
        : undefined,
    }),
    { enabled: false, priority: 30 }
  );

  if (options.customSearxngUrl && options.customSearxngUrl.trim().length > 0) {
    registry.register(
      createCustomSearxngAdapter({
        instanceUrl: options.customSearxngUrl,
        fetchImpl: options.fetchImpl,
        nowMs: options.nowMs,
        maxResponseBytes: options.maxResponseBytes,
      }),
      { enabled: true, priority: 40 }
    );
  }

  registry.register(
    createWikimediaSearchAdapter({
      fetchImpl: options.fetchImpl,
      nowMs: options.nowMs,
      maxResponseBytes: options.maxResponseBytes,
    }),
    { enabled: true, priority: 50 }
  );

  registry.register(
    createDuckDuckGoInstantAdapter({
      fetchImpl: options.fetchImpl,
      nowMs: options.nowMs,
      maxResponseBytes: options.maxResponseBytes,
    }),
    { enabled: true, priority: 60 }
  );

  return registry;
}

function resolveHostnameLabel(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return undefined;
  }
}

function resolveRequestedEntries(
  registry: SearchProviderRegistry,
  requestedIds: readonly string[] | undefined
): readonly SearchProviderRegistryEntry[] {
  if (!requestedIds || requestedIds.length === 0) {
    return registry.listEnabled();
  }
  const allById = new Map(registry.listAll().map((entry) => [entry.adapter.id, entry]));
  const selected: SearchProviderRegistryEntry[] = [];
  const seen = new Set<string>();
  for (const id of requestedIds) {
    if (seen.has(id)) continue;
    const entry = allById.get(id);
    if (entry && entry.enabled) {
      seen.add(id);
      selected.push(entry);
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
        "No matching results were returned by the active search providers.",
    };
  }

  const kinds = new Set(withItems.map((o) => o.coverage));
  const hasGeneralWeb = kinds.has("general_web");
  const hasNews = kinds.has("news");
  const hasMetasearch = kinds.has("metasearch");
  const hasEncyclopedic = kinds.has("encyclopedic");
  const hasInstant = kinds.has("instant_answer");

  if (hasNews && kinds.size === 1) {
    return {
      coverage: "news",
      isGeneralWebIndex: true,
      coverageNotice:
        "Recent news results retrieved from live search providers. Always verify critical breaking news dates.",
    };
  }
  if (hasGeneralWeb && kinds.size === 1) {
    return {
      coverage: "general_web",
      isGeneralWebIndex: true,
      coverageNotice: "Live web search results retrieved from configured providers.",
    };
  }
  if (hasMetasearch && kinds.size === 1) {
    return {
      coverage: "metasearch",
      isGeneralWebIndex: true,
      coverageNotice:
        "Results retrieved via your configured external SearXNG instance.",
    };
  }
  if (hasGeneralWeb || hasNews || hasMetasearch) {
    return {
      coverage: "mixed",
      isGeneralWebIndex: true,
      coverageNotice:
        "Combined results from live web/news search and encyclopedic/instant-answer fallback sources.",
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
    text: Array.from(new Set(attrs.map((a) => a.text))).join(" · "),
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
    const datePart = item.publishedAt ? ` [${item.publishedAt}]` : "";
    const snippetPreview = item.snippet ? ` — ${item.snippet}` : "";
    lines.push(`- ${item.title} (${item.source}${datePart})${snippetPreview}`);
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
  const registry =
    options.providerRegistry ?? createDefaultSearchProviderRegistry(options);
  const nowMs = options.nowMs ?? (() => Date.now());
  const perProviderTimeoutOverride =
    typeof options.perProviderTimeoutMs === "number" &&
    Number.isInteger(options.perProviderTimeoutMs) &&
    options.perProviderTimeoutMs >= 100 &&
    options.perProviderTimeoutMs <= WEB_SEARCH_TIMEOUT_MS
      ? options.perProviderTimeoutMs
      : undefined;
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
      version: "2.0.0",
      description:
        "Multi-provider external knowledge search using Firecrawl Search API v2 (primary), optional Tavily/Exa/SearXNG adapters, and Wikimedia + DuckDuckGo Instant Answer fallbacks.",
      capabilities: ["web_search", "news_search", "fact_lookup", "encyclopedic_search"],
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
            "Optional BCP-47 language/locale tag (e.g., en, bn, bn-BD, en-US) or bilingual.",
        },
        providers: {
          type: "array",
          minItems: 1,
          maxItems: 6,
          items: {
            type: "string",
            enum: ALLOWED_PROVIDER_IDS,
          },
          description: "Optional allowlist of configured search providers to query.",
        },
        sources: {
          type: "array",
          minItems: 1,
          maxItems: 2,
          items: {
            type: "string",
            enum: ["web", "news"],
          },
          description: "Optional source categories (`web`, `news`).",
        },
        freshness: {
          type: "string",
          enum: ["day", "week", "month", "year"],
          description: "Optional freshness window hint.",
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
      const requestedSources = Array.isArray(input.sources)
        ? (input.sources as readonly SearchSourceKind[])
        : undefined;
      const freshness =
        typeof input.freshness === "string" &&
        ["day", "week", "month", "year"].includes(input.freshness)
          ? (input.freshness as "day" | "week" | "month" | "year")
          : undefined;

      const selectedEntries = resolveRequestedEntries(registry, requestedProviders);
      if (selectedEntries.length === 0) {
        return buildAgentErrorResult({
          agentId: WEB_SEARCH_AGENT_ID,
          status: "failed",
          code: "unsupported",
          userMessage:
            "None of the requested search providers are currently enabled.",
          retryable: false,
          latencyMs: nowMs() - startMs,
        }) as AgentResult<WebSearchResultData>;
      }

      const providersQueried: string[] = [];
      const successfulOutcomes: Extract<SearchProviderOutcome, { ok: true }>[] = [];
      const failedOutcomes: Extract<SearchProviderOutcome, { ok: false }>[] = [];
      const collectedItems: NormalizedSearchItem[] = [];

      for (const entry of selectedEntries) {
        const { adapter, timeoutMs } = entry;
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

        // Stop querying fallback adapters when we already have enough unique results
        // and caller did not explicitly request a specific provider subset.
        if (
          (!requestedProviders || requestedProviders.length === 0) &&
          deduplicateAcrossProviders(collectedItems, limit).length >= limit
        ) {
          break;
        }

        providersQueried.push(adapter.id);
        const outcome = await adapter.search({
          query: rawQuery,
          limit,
          language,
          signal: context.signal,
          timeoutMs: perProviderTimeoutOverride ?? timeoutMs ?? PER_PROVIDER_TIMEOUT_MS,
          ...(requestedSources ? { sources: requestedSources } : {}),
          ...(freshness ? { freshness } : {}),
        });

        registry.recordOutcome({
          providerId: adapter.id,
          ok: outcome.ok,
          creditsUsed: outcome.ok ? outcome.creditsUsed : 0,
          errorCode: outcome.ok ? undefined : outcome.code,
          nowMs: nowMs(),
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

      const finalItems = deduplicateAcrossProviders(collectedItems, limit);
      const { coverage, isGeneralWebIndex, coverageNotice } =
        determineCoverage(successfulOutcomes);
      const attribution = buildAttribution(successfulOutcomes);
      const retrievedAt = new Date(nowMs()).toISOString();

      const sources: readonly AgentSourceItem[] = Object.freeze(
        finalItems.map((item) => {
          const domain = item.domain || resolveHostnameLabel(item.url);
          return Object.freeze({
            title: item.title,
            url: item.url,
            snippet: item.snippet,
            source: item.source,
            providerId: item.providerId,
            retrievedAt: item.retrievedAt || retrievedAt,
            ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
            ...(domain ? { domain } : {}),
            ...(item.isCached !== undefined ? { isCached: item.isCached } : {}),
          });
        })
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
        providerConsumption: registry.getConsumptionStats(),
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

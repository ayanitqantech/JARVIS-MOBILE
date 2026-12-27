/**
 * Shared contracts for pluggable Web Search provider adapters (Phase 1 & Phase 2).
 *
 * Keeps search providers modular, replaceable, and strictly isolated from UI,
 * AI providers, Firebase, and Agent execution orchestration.
 */

import type { AgentAttribution } from "../types";

export type BuiltInSearchProviderId =
  | "firecrawl"
  | "tavily"
  | "exa"
  | "custom_searxng"
  | "wikimedia"
  | "duckduckgo_instant";

export type SearchCoverageKind =
  | "general_web"
  | "news"
  | "metasearch"
  | "encyclopedic"
  | "instant_answer";

export type SearchCredentialMode = "keyless" | "managed" | "byok";

export type SearchSourceKind = "web" | "news";

export type SearchProviderErrorCode =
  | "timeout"
  | "aborted"
  | "rate_limited"
  | "blocked"
  | "auth_error"
  | "network_error"
  | "invalid_response"
  | "response_too_large"
  | "disabled"
  | "misconfigured";

export interface SearchQueryRequest {
  readonly query: string;
  readonly limit: number;
  readonly language: string;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  /** Optional requested source categories (`web`, `news`). */
  readonly sources?: readonly SearchSourceKind[];
  /** Optional freshness hint (e.g. `day`, `week`, `month`, `year`). */
  readonly freshness?: "day" | "week" | "month" | "year";
  /** Optional explicit per-request BYOK credential. Never logged or stored. */
  readonly apiKey?: string;
}

export interface NormalizedSearchItem {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly source: string;
  readonly providerId: BuiltInSearchProviderId | string;
  readonly retrievedAt: string;
  readonly publishedAt?: string;
  readonly domain?: string;
  readonly isCached?: boolean;
}

export type SearchProviderOutcome =
  | {
      readonly ok: true;
      readonly providerId: string;
      readonly providerLabel: string;
      readonly coverage: SearchCoverageKind;
      readonly items: readonly NormalizedSearchItem[];
      readonly attribution?: AgentAttribution;
      readonly creditsUsed?: number;
      readonly credentialMode?: SearchCredentialMode;
    }
  | {
      readonly ok: false;
      readonly providerId: string;
      readonly providerLabel: string;
      readonly code: SearchProviderErrorCode;
      readonly message: string;
      readonly retryable: boolean;
      readonly statusCode?: number;
    };

export type SearchFetchFunction = (
  input: string,
  init?: RequestInit
) => Promise<Response>;

export interface SearchProviderMetadata {
  /** Default execution priority (lower runs first). */
  readonly defaultPriority: number;
  /** Whether provider supports news/freshness filtering. */
  readonly supportsNews: boolean;
  /** Whether provider supports keyless anonymous access. */
  readonly supportsKeyless: boolean;
  /** Whether provider supports user-supplied BYOK keys. */
  readonly supportsByok: boolean;
  /** Whether provider terms allow persistent local caching of results. */
  readonly allowPersistentCache: boolean;
  /** Default per-provider timeout cap in milliseconds. */
  readonly defaultTimeoutMs: number;
  /** Default retry count on retryable transient errors (0 or 1). */
  readonly defaultMaxRetries: number;
  /** Honest short summary of pricing/free-tier/license terms. */
  readonly licenseSummary: string;
  /** Free-tier or rate-limit disclosure note. */
  readonly freeTierNote: string;
}

export interface SearchProviderAdapter {
  readonly id: string;
  readonly label: string;
  readonly coverage: SearchCoverageKind;
  readonly enabledByDefault: boolean;
  readonly metadata?: SearchProviderMetadata;
  search(request: SearchQueryRequest): Promise<SearchProviderOutcome>;
}

export interface SearchProviderConsumptionStats {
  readonly providerId: string;
  readonly calls: number;
  readonly successes: number;
  readonly failures: number;
  readonly creditsUsed: number;
  readonly lastCalledAtMs: number;
  readonly lastErrorCode?: SearchProviderErrorCode;
}

/**
 * Shared contracts for pluggable Web Search provider adapters (Phase 3).
 *
 * Keeps search providers modular, replaceable, and strictly isolated from UI,
 * AI providers, Firebase, and Agent execution orchestration.
 */

import type { AgentAttribution } from "../types";

export type BuiltInSearchProviderId =
  | "wikimedia"
  | "duckduckgo_instant"
  | "custom_searxng";

export type SearchCoverageKind =
  | "encyclopedic"
  | "instant_answer"
  | "metasearch";

export type SearchProviderErrorCode =
  | "timeout"
  | "aborted"
  | "rate_limited"
  | "blocked"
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
}

export interface NormalizedSearchItem {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly source: string;
  readonly providerId: BuiltInSearchProviderId | string;
  readonly retrievedAt: string;
  readonly publishedAt?: string;
}

export type SearchProviderOutcome =
  | {
      readonly ok: true;
      readonly providerId: string;
      readonly providerLabel: string;
      readonly coverage: SearchCoverageKind;
      readonly items: readonly NormalizedSearchItem[];
      readonly attribution?: AgentAttribution;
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

export interface SearchProviderAdapter {
  readonly id: string;
  readonly label: string;
  readonly coverage: SearchCoverageKind;
  readonly enabledByDefault: boolean;
  search(request: SearchQueryRequest): Promise<SearchProviderOutcome>;
}

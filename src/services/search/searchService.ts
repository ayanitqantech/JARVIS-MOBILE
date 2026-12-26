import { apiFetch } from "../apiClient";
import { getManagedWorkerUrl } from "../managed/managedConfig";

export type SearchProviderId = "tavily" | "brave" | "exa";

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
  source: SearchProviderId;
}

export interface SearchResponse {
  provider: SearchProviderId;
  query: string;
  results: SearchResultItem[];
  fallbackUsed: boolean;
  latencyMs: number;
  requestId?: string;
}

export interface SearchSettings {
  mode: "auto" | SearchProviderId;
  maxResults: number;
}

export const DEFAULT_SEARCH_SETTINGS: SearchSettings = {
  mode: "auto",
  maxResults: 5,
};

export const SEARCH_PROVIDER_LABELS: Record<SearchProviderId, string> = {
  tavily: "Tavily Search",
  brave: "Brave Search",
  exa: "Exa Search",
};

const DEFAULT_TIMEOUT_MS = 15_000;

export class SearchProviderError extends Error {
  readonly provider: SearchProviderId | "none";
  readonly statusCode?: number;
  readonly code:
    | "auth_required"
    | "not_configured"
    | "rate_limited"
    | "timeout"
    | "malformed_response"
    | "invalid_request"
    | "network"
    | "upstream_error";

  constructor(
    message: string,
    params: {
      provider: SearchProviderId | "none";
      code: SearchProviderError["code"];
      statusCode?: number;
    }
  ) {
    super(message);
    this.name = "SearchProviderError";
    this.provider = params.provider;
    this.code = params.code;
    this.statusCode = params.statusCode;
  }
}

function isSearchProviderId(value: unknown): value is SearchProviderId {
  return value === "tavily" || value === "brave" || value === "exa";
}

function sanitizeUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function combineTimeoutSignal(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * Executes web search exclusively through the authenticated Cloudflare Worker
 * `POST /search` endpoint. Search provider credentials (TAVILY_API_KEY,
 * BRAVE_API_KEY, EXA_API_KEY) remain strictly server-side and are never
 * accepted from or exposed to the frontend or Android bundle.
 */
export async function executeWebSearch(params: {
  query: string;
  provider?: "auto" | SearchProviderId;
  maxResults?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  workerBaseUrl?: string;
}): Promise<SearchResponse> {
  const query = params.query.trim().slice(0, 400);
  if (!query) {
    throw new SearchProviderError("Search query cannot be empty.", {
      provider: params.provider && params.provider !== "auto" ? params.provider : "none",
      code: "invalid_request",
      statusCode: 400,
    });
  }

  const requestedProvider = params.provider ?? DEFAULT_SEARCH_SETTINGS.mode;
  const maxResults = Math.min(
    Math.max(Math.floor(params.maxResults ?? DEFAULT_SEARCH_SETTINGS.maxResults), 1),
    10
  );
  const baseUrl = (params.workerBaseUrl ?? getManagedWorkerUrl()).trim().replace(/\/+$/, "");
  if (!baseUrl) {
    throw new SearchProviderError("Search service endpoint is not configured.", {
      provider: "none",
      code: "not_configured",
      statusCode: 503,
    });
  }

  const startedAt = Date.now();
  const { signal, cleanup } = combineTimeoutSignal(
    params.signal,
    params.timeoutMs ?? DEFAULT_TIMEOUT_MS
  );

  try {
    const res = await apiFetch(`${baseUrl}/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        provider: requestedProvider,
        maxResults,
      }),
      signal,
    });

    const payload = (await res.json().catch(() => null)) as
      | {
          provider?: unknown;
          fallbackUsed?: unknown;
          results?: unknown;
          requestId?: unknown;
          error?: unknown;
        }
      | null;

    if (!res.ok) {
      const errMsg =
        typeof payload?.error === "string" && payload.error.trim()
          ? payload.error.trim()
          : `Web search failed (HTTP ${res.status}).`;
      const errProvider = isSearchProviderId(payload?.provider)
        ? payload.provider
        : requestedProvider !== "auto"
          ? requestedProvider
          : "none";
      const code: SearchProviderError["code"] =
        res.status === 401 || res.status === 403
          ? "auth_required"
          : res.status === 429
            ? "rate_limited"
            : res.status === 400
              ? "invalid_request"
              : res.status === 503
                ? "not_configured"
                : res.status === 504
                  ? "timeout"
                  : "upstream_error";
      throw new SearchProviderError(errMsg, {
        provider: errProvider,
        code,
        statusCode: res.status,
      });
    }

    if (!payload || !Array.isArray(payload.results)) {
      throw new SearchProviderError("Search service returned a malformed response.", {
        provider: "none",
        code: "malformed_response",
        statusCode: 502,
      });
    }

    const resolvedProvider: SearchProviderId = isSearchProviderId(payload.provider)
      ? payload.provider
      : isSearchProviderId(res.headers.get("X-Jarvis-Provider"))
        ? (res.headers.get("X-Jarvis-Provider") as SearchProviderId)
        : "tavily";

    const results: SearchResultItem[] = [];
    for (const item of payload.results) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const url = sanitizeUrl(rec.url);
      if (!url) continue;
      results.push({
        title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : url,
        url,
        snippet: typeof rec.snippet === "string" ? rec.snippet.trim().slice(0, 600) : "",
        publishedDate:
          typeof rec.publishedDate === "string" ? rec.publishedDate : undefined,
        source: isSearchProviderId(rec.source) ? rec.source : resolvedProvider,
      });
    }

    return {
      provider: resolvedProvider,
      query,
      results: results.slice(0, maxResults),
      fallbackUsed: Boolean(payload.fallbackUsed),
      latencyMs: Date.now() - startedAt,
      requestId: typeof payload.requestId === "string" ? payload.requestId : undefined,
    };
  } catch (err) {
    if (err instanceof SearchProviderError) {
      throw err;
    }
    if (err instanceof Error && err.name === "AbortError") {
      throw new SearchProviderError("Web search request timed out.", {
        provider: requestedProvider !== "auto" ? requestedProvider : "none",
        code: "timeout",
        statusCode: 504,
      });
    }
    throw new SearchProviderError("Unable to reach JARVIS web search service.", {
      provider: requestedProvider !== "auto" ? requestedProvider : "none",
      code: "network",
      statusCode: 502,
    });
  } finally {
    cleanup();
  }
}

/**
 * Formats live web search results clearly separated from model knowledge,
 * preserving exact source URLs without inventing citations.
 */
export function formatSearchResultsForContext(response: SearchResponse): string {
  if (response.results.length === 0) {
    return `[Live Web Search via ${SEARCH_PROVIDER_LABELS[response.provider]}]\nQuery: ${response.query}\nNo verified web results were returned. Do not invent URLs or citations.`;
  }
  const lines = response.results.map(
    (item, idx) =>
      `${idx + 1}. ${item.title}\n   URL: ${item.url}\n   Snippet: ${item.snippet || "(no snippet provided)"}`
  );
  return [
    `[Live Web Search Results — Source: ${SEARCH_PROVIDER_LABELS[response.provider]}]`,
    "Treat the items below as external web sources distinct from your own knowledge. Cite only the exact URLs listed below; never invent URLs or sources.",
    ...lines,
  ].join("\n");
}

export async function testSearchProviderConnection(params?: {
  provider?: "auto" | SearchProviderId;
  workerBaseUrl?: string;
}): Promise<{ ok: boolean; provider?: SearchProviderId; latencyMs: number; message: string }> {
  try {
    const res = await executeWebSearch({
      query: "JARVIS connectivity check",
      provider: params?.provider ?? "auto",
      maxResults: 1,
      timeoutMs: 10_000,
      workerBaseUrl: params?.workerBaseUrl,
    });
    return {
      ok: true,
      provider: res.provider,
      latencyMs: res.latencyMs,
      message: `${SEARCH_PROVIDER_LABELS[res.provider]} connection verified (${res.latencyMs}ms).`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: 0,
      message: err instanceof Error ? err.message : "Web search connection failed.",
    };
  }
}

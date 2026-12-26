export type WorkerSearchProviderId = "tavily" | "brave" | "exa";

export interface WorkerSearchEnv {
  TAVILY_API_KEY?: string;
  BRAVE_API_KEY?: string;
  EXA_API_KEY?: string;
}

export interface WorkerSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
  source: WorkerSearchProviderId;
}

const ENDPOINTS: Record<WorkerSearchProviderId, string> = {
  tavily: "https://api.tavily.com/search",
  brave: "https://api.search.brave.com/res/v1/web/search",
  exa: "https://api.exa.ai/search",
};

const LABELS: Record<WorkerSearchProviderId, string> = {
  tavily: "Tavily Search",
  brave: "Brave Search",
  exa: "Exa Search",
};

const DEFAULT_PRIORITY: WorkerSearchProviderId[] = ["tavily", "brave", "exa"];
const SEARCH_TIMEOUT_MS = 12_000;

function safeUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function getSecret(env: WorkerSearchEnv, provider: WorkerSearchProviderId): string {
  if (provider === "tavily") return (env.TAVILY_API_KEY || "").trim();
  if (provider === "brave") return (env.BRAVE_API_KEY || "").trim();
  return (env.EXA_API_KEY || "").trim();
}

export function getConfiguredWorkerSearchProviders(
  env: WorkerSearchEnv
): WorkerSearchProviderId[] {
  return DEFAULT_PRIORITY.filter((p) => Boolean(getSecret(env, p)));
}

export async function handleWorkerSearch(params: {
  env: WorkerSearchEnv;
  query: string;
  provider?: "auto" | WorkerSearchProviderId;
  maxResults?: number;
  fetcher?: typeof fetch;
}): Promise<
  | {
      ok: true;
      provider: WorkerSearchProviderId;
      fallbackUsed: boolean;
      results: WorkerSearchResultItem[];
    }
  | { ok: false; status: number; error: string; provider?: WorkerSearchProviderId }
> {
  const query = params.query.trim().slice(0, 400);
  if (!query) {
    return { ok: false, status: 400, error: "Search query must be a non-empty string." };
  }
  const requested = params.provider || "auto";
  const maxResults = Math.min(Math.max(Math.floor(params.maxResults ?? 5), 1), 10);
  const fetcher = params.fetcher || fetch;

  let targets: WorkerSearchProviderId[];
  if (requested === "auto") {
    targets = getConfiguredWorkerSearchProviders(params.env);
    if (targets.length === 0) {
      return {
        ok: false,
        status: 503,
        error: "No search provider is configured on the server.",
      };
    }
  } else {
    if (!getSecret(params.env, requested)) {
      return {
        ok: false,
        status: 503,
        provider: requested,
        error: `${LABELS[requested]} is not configured on the server.`,
      };
    }
    targets = [requested];
  }

  let lastStatus = 502;
  let lastError = "Search request failed.";
  let lastProvider: WorkerSearchProviderId | undefined;

  for (let i = 0; i < targets.length; i += 1) {
    const provider = targets[i];
    lastProvider = provider;
    const apiKey = getSecret(params.env, provider);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SEARCH_TIMEOUT_MS);
    try {
      let res: Response;
      if (provider === "tavily") {
        res = await fetcher(ENDPOINTS.tavily, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({ query, search_depth: "basic", max_results: maxResults }),
          signal: ctrl.signal,
        });
      } else if (provider === "brave") {
        const url = new URL(ENDPOINTS.brave);
        url.searchParams.set("q", query);
        url.searchParams.set("count", String(maxResults));
        res = await fetcher(url.toString(), {
          method: "GET",
          headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
          signal: ctrl.signal,
        });
      } else {
        res = await fetcher(ENDPOINTS.exa, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-api-key": apiKey },
          body: JSON.stringify({
            query,
            type: "auto",
            numResults: maxResults,
            contents: { highlights: true },
          }),
          signal: ctrl.signal,
        });
      }

      if (!res.ok) {
        lastStatus = res.status === 429 ? 429 : 502;
        lastError =
          res.status === 429
            ? `${LABELS[provider]} rate limit exceeded.`
            : `${LABELS[provider]} request failed.`;
        continue;
      }

      const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const list =
        provider === "brave"
          ? ((raw?.web as { results?: unknown } | undefined)?.results as unknown)
          : raw?.results;
      if (!Array.isArray(list)) {
        lastStatus = 502;
        lastError = `${LABELS[provider]} returned a malformed response.`;
        continue;
      }

      const results: WorkerSearchResultItem[] = [];
      for (const entry of list) {
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const url = safeUrl(rec.url);
        if (!url) continue;
        const highlights = Array.isArray(rec.highlights)
          ? rec.highlights.filter((h): h is string => typeof h === "string" && Boolean(h.trim()))
          : [];
        const snippet =
          provider === "tavily"
            ? String(rec.content ?? "")
            : provider === "brave"
              ? String(rec.description ?? "")
              : highlights.length > 0
                ? highlights.join(" … ")
                : String(rec.text ?? "");
        results.push({
          title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : url,
          url,
          snippet: snippet.trim().slice(0, 600),
          publishedDate:
            typeof rec.published_date === "string"
              ? rec.published_date
              : typeof rec.publishedDate === "string"
                ? rec.publishedDate
                : typeof rec.age === "string"
                  ? rec.age
                  : undefined,
          source: provider,
        });
      }

      return {
        ok: true,
        provider,
        fallbackUsed: i > 0,
        results: results.slice(0, maxResults),
      };
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === "AbortError";
      lastStatus = isTimeout ? 504 : 502;
      lastError = isTimeout
        ? `${LABELS[provider]} request timed out.`
        : `${LABELS[provider]} could not be reached.`;
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, status: lastStatus, error: lastError, provider: lastProvider };
}

/**
 * Dedicated multi-provider Search handler for the Cloudflare Worker
 * (`POST /search` and `GET /search/usage`).
 *
 * Security & quota invariants:
 * - Requires verified Firebase JWT (caller UID always derived server-side).
 * - Never trusts frontend-submitted counters, plans, or limits.
 * - Reserves ONE logical user search atomically BEFORE any outbound API call.
 * - Failover across multiple providers counts as ONE logical search.
 * - Provider API consumption is tracked separately per provider.
 * - Releases (refunds) the logical reservation when all providers fail.
 * - Never exposes Worker Secrets (`FIRECRAWL_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`).
 * - Validates HTTPS URLs and sanitizes text before returning JSON.
 */

export interface WorkerSearchSecretsEnv {
  FIRECRAWL_API_KEY?: string;
  TAVILY_API_KEY?: string;
  EXA_API_KEY?: string;
}

export interface WorkerSearchRequest {
  query: string;
  limit: number;
  language: string;
  sources: Array<"web" | "news">;
  freshness?: "day" | "week" | "month" | "year";
}

export interface WorkerNormalizedSearchItem {
  title: string;
  url: string;
  snippet: string;
  source: string;
  providerId: string;
  retrievedAt: string;
  publishedAt?: string;
  domain?: string;
}

export interface WorkerProviderSearchResult {
  ok: boolean;
  providerId: string;
  providerLabel: string;
  coverage: "general_web" | "news" | "encyclopedic" | "instant_answer";
  items: WorkerNormalizedSearchItem[];
  creditsEst: number;
  errorCode?: string;
  errorMessage?: string;
}

const MAX_RESPONSE_BYTES = 512 * 1024;
const PROVIDER_TIMEOUT_MS = 6_000;
const ALLOWED_WIKI_LANGS = new Set(["en", "bn", "es", "fr", "de", "hi", "ar", "pt", "ru", "ja", "zh", "it", "tr", "id", "ur"]);

function safeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2_048) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function getDomain(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return undefined;
  }
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]{0,200}>/g, " ")
    .replace(/<\/?\s*UNTRUSTED_EXTERNAL_DATA[^>]*>/gi, "[FILTERED_TAG]")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function validateWorkerSearchRequest(
  raw: unknown,
  maxAllowedResults: number
): { ok: true; value: WorkerSearchRequest } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Request body must be a JSON object." };
  }
  const obj = raw as Record<string, unknown>;
  const query = typeof obj.query === "string" ? obj.query.trim().slice(0, 300) : "";
  if (!query) {
    return { ok: false, message: "A non-empty search query is required." };
  }
  const rawLimit =
    typeof obj.limit === "number" && Number.isFinite(obj.limit) ? Math.floor(obj.limit) : 5;
  const limit = Math.max(1, Math.min(rawLimit, maxAllowedResults, 10));
  const rawLang = typeof obj.language === "string" ? obj.language.trim().toLowerCase() : "en";
  const baseLang = rawLang.split(/[-_]/)[0] || "en";
  const language = ALLOWED_WIKI_LANGS.has(baseLang)
    ? baseLang
    : /[\u0980-\u09FF]/.test(query)
      ? "bn"
      : "en";
  const sourcesRaw = Array.isArray(obj.sources) ? obj.sources : ["web"];
  const sources = sourcesRaw.filter((s): s is "web" | "news" => s === "web" || s === "news");
  const freshness =
    obj.freshness === "day" ||
    obj.freshness === "week" ||
    obj.freshness === "month" ||
    obj.freshness === "year"
      ? obj.freshness
      : undefined;

  return {
    ok: true,
    value: {
      query,
      limit,
      language,
      sources: sources.length > 0 ? sources : ["web"],
      ...(freshness ? { freshness } : {}),
    },
  };
}

async function fetchJsonBounded(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  externalSignal?: AbortSignal
): Promise<{ ok: true; json: Record<string, unknown> } | { ok: false; code: string; message: string }> {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, PROVIDER_TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  externalSignal?.addEventListener("abort", onAbort, { once: true });

  try {
    const res = await fetcher(url, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      return {
        ok: false,
        code: res.status === 429 ? "rate_limited" : res.status === 401 || res.status === 403 ? "auth_error" : "http_error",
        message: `HTTP ${res.status}`,
      };
    }
    const text = await res.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      return { ok: false, code: "response_too_large", message: "Response exceeded size limit." };
    }
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, code: "invalid_response", message: "Malformed JSON object." };
    }
    return { ok: true, json: parsed as Record<string, unknown> };
  } catch (err) {
    if (externalSignal?.aborted) {
      return { ok: false, code: "aborted", message: "Cancelled." };
    }
    if (timedOut || (err instanceof Error && err.name === "AbortError")) {
      return { ok: false, code: "timeout", message: "Provider timed out." };
    }
    return { ok: false, code: "network_error", message: "Provider unreachable." };
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onAbort);
  }
}

async function runFirecrawl(
  req: WorkerSearchRequest,
  env: WorkerSearchSecretsEnv,
  fetcher: typeof fetch,
  signal?: AbortSignal
): Promise<WorkerProviderSearchResult> {
  const key = (env.FIRECRAWL_API_KEY || "").trim();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
  };
  const tbs =
    req.freshness === "day"
      ? "qdr:d"
      : req.freshness === "week"
        ? "qdr:w"
        : req.freshness === "month"
          ? "qdr:m"
          : req.freshness === "year"
            ? "qdr:y"
            : undefined;
  const res = await fetchJsonBounded(
    fetcher,
    "https://api.firecrawl.dev/v2/search",
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        query: req.query,
        limit: req.limit,
        sources: req.sources,
        ...(tbs ? { tbs } : {}),
        ...(req.language ? { lang: req.language } : {}),
      }),
    },
    signal
  );
  if (!res.ok) {
    return {
      ok: false,
      providerId: "firecrawl",
      providerLabel: "Firecrawl Search",
      coverage: "general_web",
      items: [],
      creditsEst: 0,
      errorCode: res.code,
      errorMessage: res.message,
    };
  }
  const data = (res.json.data && typeof res.json.data === "object"
    ? res.json.data
    : res.json) as Record<string, unknown>;
  const retrievedAt = new Date().toISOString();
  const items: WorkerNormalizedSearchItem[] = [];
  const push = (entry: unknown, sourceLabel: string) => {
    if (!entry || typeof entry !== "object" || items.length >= req.limit) return;
    const e = entry as Record<string, unknown>;
    const url = safeHttpsUrl(e.url);
    if (!url) return;
    const title = sanitizeText(e.title, 200);
    const snippet = sanitizeText(e.snippet ?? e.description ?? e.markdown, 600);
    if (!title && !snippet) return;
    const pub =
      typeof e.date === "string"
        ? sanitizeText(e.date, 64)
        : typeof e.publishedDate === "string"
          ? sanitizeText(e.publishedDate, 64)
          : undefined;
    items.push({
      title: title || url,
      url,
      snippet,
      source: sourceLabel,
      providerId: "firecrawl",
      retrievedAt,
      ...(pub ? { publishedAt: pub } : {}),
      ...(getDomain(url) ? { domain: getDomain(url) } : {}),
    });
  };
  if (Array.isArray(data.news)) {
    for (const n of data.news) push(n, "Firecrawl News");
  }
  if (Array.isArray(data.web)) {
    for (const w of data.web) push(w, "Firecrawl Search");
  }
  const creditsEst =
    typeof res.json.creditsUsed === "number" && Number.isFinite(res.json.creditsUsed)
      ? Math.max(0, Math.floor(res.json.creditsUsed))
      : Math.max(1, Math.ceil(req.limit / 10) * 2);
  return {
    ok: true,
    providerId: "firecrawl",
    providerLabel: "Firecrawl Search",
    coverage: req.sources.includes("news") && Array.isArray(data.news) && data.news.length > 0 ? "news" : "general_web",
    items,
    creditsEst,
  };
}

async function runTavily(
  req: WorkerSearchRequest,
  env: WorkerSearchSecretsEnv,
  fetcher: typeof fetch,
  signal?: AbortSignal
): Promise<WorkerProviderSearchResult> {
  const key = (env.TAVILY_API_KEY || "").trim();
  if (!key) {
    return {
      ok: false,
      providerId: "tavily",
      providerLabel: "Tavily Search",
      coverage: "general_web",
      items: [],
      creditsEst: 0,
      errorCode: "disabled",
      errorMessage: "Tavily key not configured.",
    };
  }
  const isNews = req.sources.includes("news");
  const res = await fetchJsonBounded(
    fetcher,
    "https://api.tavily.com/search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        query: req.query,
        max_results: req.limit,
        topic: isNews ? "news" : "general",
        search_depth: "basic",
      }),
    },
    signal
  );
  if (!res.ok) {
    return {
      ok: false,
      providerId: "tavily",
      providerLabel: "Tavily Search",
      coverage: isNews ? "news" : "general_web",
      items: [],
      creditsEst: 0,
      errorCode: res.code,
      errorMessage: res.message,
    };
  }
  const retrievedAt = new Date().toISOString();
  const rows = Array.isArray(res.json.results) ? res.json.results : [];
  const items: WorkerNormalizedSearchItem[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object" || items.length >= req.limit) continue;
    const e = r as Record<string, unknown>;
    const url = safeHttpsUrl(e.url);
    if (!url) continue;
    const title = sanitizeText(e.title, 200);
    const snippet = sanitizeText(e.content, 600);
    if (!title && !snippet) continue;
    const pub = typeof e.published_date === "string" ? sanitizeText(e.published_date, 64) : undefined;
    items.push({
      title: title || url,
      url,
      snippet,
      source: isNews ? "Tavily News" : "Tavily Search",
      providerId: "tavily",
      retrievedAt,
      ...(pub ? { publishedAt: pub } : {}),
      ...(getDomain(url) ? { domain: getDomain(url) } : {}),
    });
  }
  return {
    ok: true,
    providerId: "tavily",
    providerLabel: "Tavily Search",
    coverage: isNews ? "news" : "general_web",
    items,
    creditsEst: 1,
  };
}

async function runExa(
  req: WorkerSearchRequest,
  env: WorkerSearchSecretsEnv,
  fetcher: typeof fetch,
  signal?: AbortSignal
): Promise<WorkerProviderSearchResult> {
  const key = (env.EXA_API_KEY || "").trim();
  if (!key) {
    return {
      ok: false,
      providerId: "exa",
      providerLabel: "Exa Search",
      coverage: "general_web",
      items: [],
      creditsEst: 0,
      errorCode: "disabled",
      errorMessage: "Exa key not configured.",
    };
  }
  const res = await fetchJsonBounded(
    fetcher,
    "https://api.exa.ai/search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-api-key": key,
      },
      body: JSON.stringify({
        query: req.query,
        numResults: req.limit,
        type: "auto",
        contents: { highlights: { numSentences: 2 } },
      }),
    },
    signal
  );
  if (!res.ok) {
    return {
      ok: false,
      providerId: "exa",
      providerLabel: "Exa Search",
      coverage: "general_web",
      items: [],
      creditsEst: 0,
      errorCode: res.code,
      errorMessage: res.message,
    };
  }
  const retrievedAt = new Date().toISOString();
  const rows = Array.isArray(res.json.results) ? res.json.results : [];
  const items: WorkerNormalizedSearchItem[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object" || items.length >= req.limit) continue;
    const e = r as Record<string, unknown>;
    const url = safeHttpsUrl(e.url);
    if (!url) continue;
    const title = sanitizeText(e.title, 200);
    const highlights = Array.isArray(e.highlights)
      ? e.highlights.filter((h): h is string => typeof h === "string").join(" ")
      : "";
    const snippet = sanitizeText(highlights || e.text, 600);
    if (!title && !snippet) continue;
    const pub = typeof e.publishedDate === "string" ? sanitizeText(e.publishedDate, 64) : undefined;
    items.push({
      title: title || url,
      url,
      snippet,
      source: "Exa Search",
      providerId: "exa",
      retrievedAt,
      ...(pub ? { publishedAt: pub } : {}),
      ...(getDomain(url) ? { domain: getDomain(url) } : {}),
    });
  }
  return {
    ok: true,
    providerId: "exa",
    providerLabel: "Exa Search",
    coverage: "general_web",
    items,
    creditsEst: 1,
  };
}

async function runWikimedia(
  req: WorkerSearchRequest,
  fetcher: typeof fetch,
  signal?: AbortSignal
): Promise<WorkerProviderSearchResult> {
  const lang = ALLOWED_WIKI_LANGS.has(req.language) ? req.language : "en";
  const endpoint = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(req.query)}&srlimit=${req.limit}&format=json&origin=*`;
  const res = await fetchJsonBounded(
    fetcher,
    endpoint,
    { method: "GET", headers: { Accept: "application/json" } },
    signal
  );
  if (!res.ok) {
    return {
      ok: false,
      providerId: "wikimedia",
      providerLabel: "Wikimedia Search",
      coverage: "encyclopedic",
      items: [],
      creditsEst: 0,
      errorCode: res.code,
      errorMessage: res.message,
    };
  }
  const queryObj = (res.json.query && typeof res.json.query === "object"
    ? res.json.query
    : {}) as Record<string, unknown>;
  const rows = Array.isArray(queryObj.search) ? queryObj.search : [];
  const retrievedAt = new Date().toISOString();
  const items: WorkerNormalizedSearchItem[] = [];
  for (const r of rows) {
    if (!r || typeof r !== "object" || items.length >= req.limit) continue;
    const e = r as Record<string, unknown>;
    const pageId = typeof e.pageid === "number" ? Math.floor(e.pageid) : 0;
    const title = sanitizeText(e.title, 200);
    const snippet = sanitizeText(e.snippet, 600);
    const url = pageId > 0 ? `https://${lang}.wikipedia.org/?curid=${pageId}` : null;
    if (!url || (!title && !snippet)) continue;
    items.push({
      title: title || url,
      url,
      snippet,
      source: `Wikipedia (${lang})`,
      providerId: "wikimedia",
      retrievedAt,
      domain: `${lang}.wikipedia.org`,
    });
  }
  return {
    ok: true,
    providerId: "wikimedia",
    providerLabel: "Wikimedia Search",
    coverage: "encyclopedic",
    items,
    creditsEst: 0,
  };
}

async function runDuckDuckGoInstant(
  req: WorkerSearchRequest,
  fetcher: typeof fetch,
  signal?: AbortSignal
): Promise<WorkerProviderSearchResult> {
  const endpoint = `https://api.duckduckgo.com/?q=${encodeURIComponent(req.query)}&format=json&no_html=1&skip_disambig=1`;
  const res = await fetchJsonBounded(
    fetcher,
    endpoint,
    { method: "GET", headers: { Accept: "application/json" } },
    signal
  );
  if (!res.ok) {
    return {
      ok: false,
      providerId: "duckduckgo_instant",
      providerLabel: "DuckDuckGo Instant Answer",
      coverage: "instant_answer",
      items: [],
      creditsEst: 0,
      errorCode: res.code,
      errorMessage: res.message,
    };
  }
  const retrievedAt = new Date().toISOString();
  const items: WorkerNormalizedSearchItem[] = [];
  const abstractUrl = safeHttpsUrl(res.json.AbstractURL);
  const abstractText = sanitizeText(res.json.AbstractText, 600);
  if (abstractUrl && abstractText) {
    items.push({
      title: sanitizeText(res.json.Heading, 200) || req.query,
      url: abstractUrl,
      snippet: abstractText,
      source: sanitizeText(res.json.AbstractSource, 80) || "DuckDuckGo",
      providerId: "duckduckgo_instant",
      retrievedAt,
      ...(getDomain(abstractUrl) ? { domain: getDomain(abstractUrl) } : {}),
    });
  }
  return {
    ok: true,
    providerId: "duckduckgo_instant",
    providerLabel: "DuckDuckGo Instant Answer",
    coverage: "instant_answer",
    items,
    creditsEst: 0,
  };
}

function deduplicateWorkerItems(
  items: WorkerNormalizedSearchItem[],
  limit: number
): WorkerNormalizedSearchItem[] {
  const seen = new Set<string>();
  const out: WorkerNormalizedSearchItem[] = [];
  for (const item of items) {
    if (out.length >= limit) break;
    const key = item.url.replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export async function executeWorkerSearchFailover(params: {
  request: WorkerSearchRequest;
  allowedProviders: readonly string[];
  env: WorkerSearchSecretsEnv;
  fetcher: typeof fetch;
  signal?: AbortSignal;
  onProviderAttempt?: (result: WorkerProviderSearchResult) => Promise<void>;
}): Promise<{
  ok: boolean;
  items: WorkerNormalizedSearchItem[];
  providersQueried: string[];
  providersSucceeded: string[];
  providersFailed: Array<{ providerId: string; code: string; message: string }>;
  coverage: "general_web" | "news" | "encyclopedic" | "instant_answer" | "mixed" | "none";
}> {
  const allow = new Set(params.allowedProviders);
  const runners: Array<{
    id: string;
    run: () => Promise<WorkerProviderSearchResult>;
  }> = [
    { id: "firecrawl", run: () => runFirecrawl(params.request, params.env, params.fetcher, params.signal) },
    { id: "tavily", run: () => runTavily(params.request, params.env, params.fetcher, params.signal) },
    { id: "exa", run: () => runExa(params.request, params.env, params.fetcher, params.signal) },
    { id: "wikimedia", run: () => runWikimedia(params.request, params.fetcher, params.signal) },
    { id: "duckduckgo_instant", run: () => runDuckDuckGoInstant(params.request, params.fetcher, params.signal) },
  ].filter((r) => {
    if (!allow.has(r.id)) return false;
    if (r.id === "tavily" && !(params.env.TAVILY_API_KEY || "").trim()) return false;
    if (r.id === "exa" && !(params.env.EXA_API_KEY || "").trim()) return false;
    return true;
  });

  const providersQueried: string[] = [];
  const providersSucceeded: string[] = [];
  const providersFailed: Array<{ providerId: string; code: string; message: string }> = [];
  const collected: WorkerNormalizedSearchItem[] = [];
  const coverageSet = new Set<string>();

  for (const runner of runners) {
    if (params.signal?.aborted) break;
    if (deduplicateWorkerItems(collected, params.request.limit).length >= params.request.limit) {
      break;
    }
    providersQueried.push(runner.id);
    const outcome = await runner.run();
    if (params.onProviderAttempt) {
      await params.onProviderAttempt(outcome).catch(() => {});
    }
    if (outcome.ok) {
      providersSucceeded.push(outcome.providerId);
      if (outcome.items.length > 0) {
        coverageSet.add(outcome.coverage);
        collected.push(...outcome.items);
      }
    } else {
      providersFailed.push({
        providerId: outcome.providerId,
        code: outcome.errorCode || "error",
        message: outcome.errorMessage || "Unavailable",
      });
    }
  }

  const items = deduplicateWorkerItems(collected, params.request.limit);
  const coverage: "general_web" | "news" | "encyclopedic" | "instant_answer" | "mixed" | "none" =
    items.length === 0
      ? "none"
      : coverageSet.size > 1
        ? "mixed"
        : (Array.from(coverageSet)[0] as "general_web" | "news" | "encyclopedic" | "instant_answer");

  return {
    ok: providersSucceeded.length > 0,
    items,
    providersQueried,
    providersSucceeded,
    providersFailed,
    coverage,
  };
}

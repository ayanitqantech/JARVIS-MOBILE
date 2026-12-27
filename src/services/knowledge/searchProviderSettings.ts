/**
 * Non-secret per-UID Search Provider Settings & BYOK Management (Phase 5).
 *
 * Security invariants:
 * - API keys are stored EXCLUSIVELY via `secureKeyStorage.ts` (Android Keystore,
 *   iOS Keychain, or session-only memory on web). NEVER written to Firestore,
 *   localStorage, SQLite, or logs.
 * - Strict UID isolation for both preferences and keys.
 * - When a provider is set to BYOK mode, JARVIS NEVER silently falls back to
 *   managed credentials and BYOK searches do NOT consume JARVIS managed credits.
 */

import {
  getSearchProviderApiKey,
  maskApiKey,
  removeSearchProviderApiKey,
  setSearchProviderApiKey,
} from "../secureKeyStorage";
import { createExaSearchAdapter } from "../agents/searchProviders/exaSearchAdapter";
import { createFirecrawlSearchAdapter } from "../agents/searchProviders/firecrawlSearchAdapter";
import { validateCustomHttpsEndpoint } from "../agents/searchProviders/httpHelpers";
import { createTavilySearchAdapter } from "../agents/searchProviders/tavilySearchAdapter";
import type {
  SearchCredentialMode,
  SearchFetchFunction,
} from "../agents/searchProviders/types";

export interface SearchProviderCatalogItem {
  readonly id: "firecrawl" | "tavily" | "exa" | "custom_searxng" | "wikimedia" | "duckduckgo_instant";
  readonly label: string;
  readonly defaultPriority: number;
  readonly defaultEnabled: boolean;
  readonly supportsKeyless: boolean;
  readonly supportsByok: boolean;
  readonly supportsNews: boolean;
  readonly allowPersistentCache: boolean;
  readonly licenseNote: string;
  readonly freeTierNote: string;
}

export const SEARCH_PROVIDER_CATALOG: readonly SearchProviderCatalogItem[] = Object.freeze([
  {
    id: "firecrawl",
    label: "Firecrawl Search",
    defaultPriority: 10,
    defaultEnabled: true,
    supportsKeyless: true,
    supportsByok: true,
    supportsNews: true,
    allowPersistentCache: true,
    licenseNote: "Hosted API v2 (commercial terms apply).",
    freeTierNote: "Keyless IP-limited access; optional API key (free tier ~1,000 credits/mo).",
  },
  {
    id: "tavily",
    label: "Tavily Search",
    defaultPriority: 20,
    defaultEnabled: false,
    supportsKeyless: false,
    supportsByok: true,
    supportsNews: true,
    allowPersistentCache: true,
    licenseNote: "API key required (commercial OK).",
    freeTierNote: "Researcher free plan: ~1,000 credits/mo, no credit card.",
  },
  {
    id: "exa",
    label: "Exa Search",
    defaultPriority: 30,
    defaultEnabled: false,
    supportsKeyless: false,
    supportsByok: true,
    supportsNews: true,
    allowPersistentCache: true,
    licenseNote: "API key required (commercial OK).",
    freeTierNote: "Starter free credits (~$10/mo, no credit card).",
  },
  {
    id: "custom_searxng",
    label: "Custom SearXNG",
    defaultPriority: 40,
    defaultEnabled: false,
    supportsKeyless: true,
    supportsByok: false,
    supportsNews: true,
    allowPersistentCache: true,
    licenseNote: "AGPL-3.0 (user-supplied HTTPS instance only).",
    freeTierNote: "Depends on your own hosted instance.",
  },
  {
    id: "wikimedia",
    label: "Wikimedia / Wikipedia",
    defaultPriority: 50,
    defaultEnabled: true,
    supportsKeyless: true,
    supportsByok: false,
    supportsNews: false,
    allowPersistentCache: true,
    licenseNote: "CC BY-SA 4.0 (attribution required).",
    freeTierNote: "Free keyless fallback (encyclopedic & Bengali support).",
  },
  {
    id: "duckduckgo_instant",
    label: "DuckDuckGo Instant Answer",
    defaultPriority: 60,
    defaultEnabled: true,
    supportsKeyless: true,
    supportsByok: false,
    supportsNews: false,
    allowPersistentCache: true,
    licenseNote: "Public free endpoint (attribution required).",
    freeTierNote: "Free keyless entity & instant-answer fallback.",
  },
]);

export interface StoredSearchProviderPref {
  readonly enabled: boolean;
  readonly priority: number;
  readonly credentialMode: SearchCredentialMode;
}

export interface SearchUserPreferences {
  readonly providers: Record<string, StoredSearchProviderPref>;
  readonly customSearxngUrl: string;
}

export interface PublicSearchProviderView extends SearchProviderCatalogItem {
  readonly enabled: boolean;
  readonly priority: number;
  readonly credentialMode: SearchCredentialMode;
  readonly hasByokKey: boolean;
  readonly maskedKey: string;
}

const memPrefsByUid = new Map<string, SearchUserPreferences>();

function storageKey(uid: string): string {
  return `jarvis_search_prefs_v1_${uid.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80)}`;
}

export function buildDefaultSearchPreferences(): SearchUserPreferences {
  const providers: Record<string, StoredSearchProviderPref> = {};
  for (const item of SEARCH_PROVIDER_CATALOG) {
    providers[item.id] = {
      enabled: item.defaultEnabled,
      priority: item.defaultPriority,
      credentialMode: item.supportsKeyless ? "keyless" : "byok",
    };
  }
  return { providers, customSearxngUrl: "" };
}

export function loadSearchPreferences(uid: string): SearchUserPreferences {
  const defaults = buildDefaultSearchPreferences();
  const key = storageKey(uid);
  const fromMem = memPrefsByUid.get(key);
  if (fromMem) return fromMem;

  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SearchUserPreferences>;
        const mergedProviders: Record<string, StoredSearchProviderPref> = {
          ...defaults.providers,
        };
        if (parsed.providers && typeof parsed.providers === "object") {
          for (const item of SEARCH_PROVIDER_CATALOG) {
            const p = parsed.providers[item.id];
            if (!p || typeof p !== "object") continue;
            mergedProviders[item.id] = {
              enabled: typeof p.enabled === "boolean" ? p.enabled : item.defaultEnabled,
              priority:
                typeof p.priority === "number" && Number.isFinite(p.priority)
                  ? Math.max(1, Math.min(999, Math.floor(p.priority)))
                  : item.defaultPriority,
              credentialMode:
                p.credentialMode === "byok" ||
                p.credentialMode === "managed" ||
                p.credentialMode === "keyless"
                  ? p.credentialMode
                  : item.supportsKeyless
                    ? "keyless"
                    : "byok",
            };
          }
        }
        const safeUrl =
          typeof parsed.customSearxngUrl === "string"
            ? validateCustomHttpsEndpoint(parsed.customSearxngUrl) || ""
            : "";
        const result: SearchUserPreferences = {
          providers: mergedProviders,
          customSearxngUrl: safeUrl,
        };
        memPrefsByUid.set(key, result);
        return result;
      }
    }
  } catch {
    // Ignore storage read errors
  }

  return defaults;
}

export function saveSearchPreferences(
  uid: string,
  prefs: SearchUserPreferences
): void {
  const key = storageKey(uid);
  const safeUrl = prefs.customSearxngUrl
    ? validateCustomHttpsEndpoint(prefs.customSearxngUrl) || ""
    : "";
  const sanitized: SearchUserPreferences = {
    providers: { ...prefs.providers },
    customSearxngUrl: safeUrl,
  };
  memPrefsByUid.set(key, sanitized);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, JSON.stringify(sanitized));
    }
  } catch {
    // Ignore storage quota/private mode errors
  }
}

export function wipeSearchPreferences(uid: string): void {
  const key = storageKey(uid);
  memPrefsByUid.delete(key);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore
  }
}

export async function listPublicSearchProviderViews(
  uid: string
): Promise<PublicSearchProviderView[]> {
  const prefs = loadSearchPreferences(uid);
  const views: PublicSearchProviderView[] = [];
  for (const item of SEARCH_PROVIDER_CATALOG) {
    const p = prefs.providers[item.id] || {
      enabled: item.defaultEnabled,
      priority: item.defaultPriority,
      credentialMode: item.supportsKeyless ? "keyless" : "byok",
    };
    const key = item.supportsByok
      ? await getSearchProviderApiKey(uid, item.id).catch(() => "")
      : "";
    views.push({
      ...item,
      enabled: p.enabled,
      priority: p.priority,
      credentialMode: p.credentialMode,
      hasByokKey: Boolean(key),
      maskedKey: key ? maskApiKey(key) : "",
    });
  }
  return views.sort((a, b) => a.priority - b.priority);
}

export async function saveSearchByokKey(
  uid: string,
  providerId: "firecrawl" | "tavily" | "exa",
  apiKey: string
): Promise<void> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    throw new Error("API key cannot be empty.");
  }
  await setSearchProviderApiKey(uid, providerId, trimmed);
  const prefs = loadSearchPreferences(uid);
  const existing = prefs.providers[providerId];
  saveSearchPreferences(uid, {
    ...prefs,
    providers: {
      ...prefs.providers,
      [providerId]: {
        enabled: true,
        priority: existing?.priority ?? 20,
        credentialMode: "byok",
      },
    },
  });
}

export async function deleteSearchByokKey(
  uid: string,
  providerId: "firecrawl" | "tavily" | "exa"
): Promise<void> {
  await removeSearchProviderApiKey(uid, providerId);
  const prefs = loadSearchPreferences(uid);
  const catalog = SEARCH_PROVIDER_CATALOG.find((c) => c.id === providerId);
  const existing = prefs.providers[providerId];
  saveSearchPreferences(uid, {
    ...prefs,
    providers: {
      ...prefs.providers,
      [providerId]: {
        enabled: catalog?.supportsKeyless ? existing?.enabled ?? true : false,
        priority: existing?.priority ?? catalog?.defaultPriority ?? 30,
        credentialMode: catalog?.supportsKeyless ? "keyless" : "byok",
      },
    },
  });
}

export async function hasAnyActiveByokSearchKey(uid: string): Promise<boolean> {
  const prefs = loadSearchPreferences(uid);
  for (const id of ["firecrawl", "tavily", "exa"] as const) {
    const p = prefs.providers[id];
    if (p?.enabled && p.credentialMode === "byok") {
      const key = await getSearchProviderApiKey(uid, id).catch(() => "");
      if (key.trim()) return true;
    }
  }
  return false;
}

export async function testSearchProviderByokKey(params: {
  uid: string;
  providerId: "firecrawl" | "tavily" | "exa";
  candidateKey?: string;
  fetchImpl?: SearchFetchFunction;
}): Promise<{ ok: boolean; message: string }> {
  const key = (
    params.candidateKey ??
    (await getSearchProviderApiKey(params.uid, params.providerId).catch(() => ""))
  ).trim();
  if (!key) {
    return { ok: false, message: "No API key provided or saved for this provider." };
  }
  const ctrl = new AbortController();
  const req = {
    query: "JARVIS test",
    limit: 1,
    language: "en",
    signal: ctrl.signal,
    timeoutMs: 6_000,
    apiKey: key,
  };
  const outcome =
    params.providerId === "firecrawl"
      ? await createFirecrawlSearchAdapter({ fetchImpl: params.fetchImpl, requireApiKey: true }).search(req)
      : params.providerId === "tavily"
        ? await createTavilySearchAdapter({ fetchImpl: params.fetchImpl }).search(req)
        : await createExaSearchAdapter({ fetchImpl: params.fetchImpl }).search(req);

  if (outcome.ok) {
    return { ok: true, message: `Connected to ${outcome.providerLabel} successfully.` };
  }
  return { ok: false, message: outcome.message };
}

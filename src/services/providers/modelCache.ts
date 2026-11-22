import type { ProviderId } from "../../types/jarvis";
import type { DiscoveredModel } from "./types";

const MODEL_CACHE_TTL_MS = 15 * 60 * 1000;
const STORAGE_PREFIX = "jarvis_model_cache_v1_";
const SAFE_CHARS = /[^a-zA-Z0-9_.:-]/g;

interface CachedEntry {
  fetchedAt: number;
  models: DiscoveredModel[];
}

const memoryCache = new Map<string, CachedEntry>();

function sanitizePart(raw: string | undefined): string {
  if (!raw) return "default";
  return raw.replace(SAFE_CHARS, "_").slice(0, 80) || "default";
}

function buildCacheKey(
  cacheScope: string | undefined,
  providerId: ProviderId,
  endpointKey?: string
): string {
  const scope = sanitizePart(cacheScope);
  const endpoint = sanitizePart(endpointKey || "official");
  return `${STORAGE_PREFIX}${scope}_${providerId}_${endpoint}`;
}

function isValidCachedModel(item: unknown): item is DiscoveredModel {
  if (!item || typeof item !== "object") return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.trim().length > 0 &&
    typeof candidate.compatible === "boolean" &&
    typeof candidate.priorityScore === "number"
  );
}

export function getCachedModels(params: {
  cacheScope?: string;
  providerId: ProviderId;
  endpointKey?: string;
}): DiscoveredModel[] | null {
  const key = buildCacheKey(
    params.cacheScope,
    params.providerId,
    params.endpointKey
  );
  const now = Date.now();

  const memEntry = memoryCache.get(key);
  if (memEntry) {
    if (now - memEntry.fetchedAt < MODEL_CACHE_TTL_MS && memEntry.models.length > 0) {
      return memEntry.models;
    }
    memoryCache.delete(key);
  }

  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CachedEntry> | null;
        if (
          parsed &&
          typeof parsed.fetchedAt === "number" &&
          now - parsed.fetchedAt < MODEL_CACHE_TTL_MS &&
          Array.isArray(parsed.models)
        ) {
          const validModels = parsed.models.filter(isValidCachedModel);
          if (validModels.length > 0) {
            const entry: CachedEntry = {
              fetchedAt: parsed.fetchedAt,
              models: validModels,
            };
            memoryCache.set(key, entry);
            return validModels;
          }
        }
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage read/parse errors and fetch fresh models
  }

  return null;
}

export function setCachedModels(params: {
  cacheScope?: string;
  providerId: ProviderId;
  endpointKey?: string;
  models: DiscoveredModel[];
}): void {
  const key = buildCacheKey(
    params.cacheScope,
    params.providerId,
    params.endpointKey
  );
  const entry: CachedEntry = {
    fetchedAt: Date.now(),
    models: params.models,
  };
  memoryCache.set(key, entry);

  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, JSON.stringify(entry));
    }
  } catch {
    // Ignore localStorage quota/private mode errors
  }
}

export function invalidateProviderModelCache(
  cacheScope: string | undefined,
  providerId: ProviderId
): void {
  const prefix = `${STORAGE_PREFIX}${sanitizePart(cacheScope)}_${providerId}_`;
  for (const key of Array.from(memoryCache.keys())) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }

  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const toRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith(prefix)) {
          toRemove.push(key);
        }
      }
      for (const key of toRemove) {
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage errors
  }
}

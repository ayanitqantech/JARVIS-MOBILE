import { UNIVERSAL_PROVIDER_TEMPLATES } from "../../constants/jarvisDefaults";
import type {
  UniversalCapabilityKey,
  UniversalModelRecord,
  UniversalProviderInstance,
} from "../../types/jarvis";
import { apiFetch } from "../apiClient";
import {
  getStoredModelCatalogForScope,
  getStoredModelCatalogs,
  recordModelCatalogRefreshError,
  saveStoredModelCatalogForInstance,
} from "../localAccountStore";
import { sanitizeSecretString } from "../secureKeyStorage";
import {
  computeCredentialFingerprint,
  diffModelCatalogs,
  MODEL_CATALOG_TTL_MS,
} from "../routing/dynamicModelRouter";
import { discoverAnthropicModels } from "./adapters/anthropicAdapter";
import { discoverElevenLabsVoices } from "./adapters/elevenLabsAdapter";
import { discoverDirectGeminiModels } from "./adapters/geminiDirectAdapter";
import { discoverOpenAICompatibleModels } from "./adapters/openaiCompatibleAdapter";
import { discoverOpenRouterModels } from "./adapters/openRouterAdapter";
import { discoverPollinationsImageModels } from "./adapters/pollinationsHfCustomAdapter";
import type { DiscoveredModel } from "./types";
import {
  extractJsonPathValue,
  smartProviderFetch,
  withTimeoutSignal,
} from "./universalHttp";

const CATALOG_TTL_MS = MODEL_CATALOG_TTL_MS;

export function isFreeOpenRouterTextOnlyModel(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase();
  return lower === "openrouter/free" || lower.endsWith(":free");
}

function mergeModelRecord(
  base: UniversalModelRecord | undefined,
  incoming: UniversalModelRecord,
  instanceId: string
): UniversalModelRecord {
  if (!base) {
    return {
      ...incoming,
      providerInstanceId: instanceId,
    };
  }
  return {
    ...base,
    ...incoming,
    providerInstanceId: instanceId,
    displayName: incoming.displayName || base.displayName,
    capabilities: {
      ...base.capabilities,
      ...incoming.capabilities,
    },
    pricingTier:
      incoming.pricingTier !== "unknown" ? incoming.pricingTier : base.pricingTier,
    pricingSummary: incoming.pricingSummary || base.pricingSummary,
    discovered: Boolean(incoming.discovered || base.discovered),
  };
}

export function getModelCatalogCacheStatus(
  uid: string,
  instanceId: string
): {
  fetchedAtMs: number | null;
  expiresAtMs: number | null;
  addedCount: number;
  removedCount: number;
  addedModelIds: string[];
  removedModelIds: string[];
  lastError: string | null;
  isStale: boolean;
} {
  const entry = getStoredModelCatalogs(uid)[instanceId];
  if (!entry) {
    return {
      fetchedAtMs: null,
      expiresAtMs: null,
      addedCount: 0,
      removedCount: 0,
      addedModelIds: [],
      removedModelIds: [],
      lastError: null,
      isStale: true,
    };
  }
  const expiresAtMs = entry.expiresAtMs ?? entry.fetchedAtMs + CATALOG_TTL_MS;
  const addedModelIds = Array.isArray(entry.addedModelIds) ? entry.addedModelIds : [];
  const removedModelIds = Array.isArray(entry.removedModelIds) ? entry.removedModelIds : [];
  return {
    fetchedAtMs: entry.fetchedAtMs,
    expiresAtMs,
    addedCount: addedModelIds.length,
    removedCount: removedModelIds.length,
    addedModelIds,
    removedModelIds,
    lastError: entry.lastError || null,
    isStale: Date.now() >= expiresAtMs,
  };
}

export function getMergedModelsForInstance(
  uid: string,
  instance: UniversalProviderInstance,
  scope?: { endpoint?: string; credentialFingerprint?: string }
): UniversalModelRecord[] {
  const template = UNIVERSAL_PROVIDER_TEMPLATES[instance.providerType];
  const curated = template?.curatedModels || [];
  const cachedEntry = scope
    ? getStoredModelCatalogForScope(
        uid,
        instance.instanceId,
        scope.endpoint,
        scope.credentialFingerprint
      )
    : getStoredModelCatalogs(uid)[instance.instanceId] || null;
  const cachedModels = Array.isArray(cachedEntry?.models)
    ? cachedEntry.models
    : [];
  const cachedIdSet = new Set(cachedModels.map((m) => m.id));
  const removedSet = new Set(
    Array.isArray(cachedEntry?.removedModelIds) ? cachedEntry.removedModelIds : []
  );
  const instanceDiscovered = Array.isArray(instance.discoveredModels)
    ? instance.discoveredModels
    : [];
  const discoveredIdSet = new Set(
    instanceDiscovered.filter((m) => m.discovered === true).map((m) => m.id)
  );

  // Static templates are NEVER proof of live availability once a live catalog has been fetched.
  const hasLiveDiscovery =
    cachedModels.length > 0 || discoveredIdSet.size > 0;

  const byId = new Map<string, UniversalModelRecord>();
  for (const m of curated) {
    const merged = mergeModelRecord(undefined, m, instance.instanceId);
    merged.source = "template";
    merged.discovered = false;
    if (
      hasLiveDiscovery &&
      !cachedIdSet.has(m.id) &&
      !discoveredIdSet.has(m.id)
    ) {
      merged.isAvailable = false;
    } else if (removedSet.has(m.id) && !cachedIdSet.has(m.id)) {
      merged.isAvailable = false;
    }
    byId.set(m.id, merged);
  }
  for (const m of cachedModels) {
    const merged = mergeModelRecord(byId.get(m.id), m, instance.instanceId);
    merged.source = m.source || "cached";
    merged.isAvailable = m.isAvailable !== false;
    byId.set(m.id, merged);
  }
  for (const m of instanceDiscovered) {
    const merged = mergeModelRecord(byId.get(m.id), m, instance.instanceId);
    merged.source = m.discovered ? "discovered" : merged.source || "cached";
    if (removedSet.has(m.id) && !m.discovered) {
      merged.isAvailable = false;
    } else if (m.isAvailable !== undefined) {
      merged.isAvailable = m.isAvailable;
    }
    byId.set(m.id, merged);
  }
  return Array.from(byId.values());
}

export function filterModelsByCapability(
  models: UniversalModelRecord[],
  capability: UniversalCapabilityKey | "document_analysis",
  options?: { freeOnly?: boolean }
): UniversalModelRecord[] {
  return models.filter((m) => {
    if (options?.freeOnly && m.pricingTier !== "free") {
      return false;
    }
    if (m.providerType === "elevenlabs" && capability !== "tts") {
      return false;
    }
    if (capability === "image_generation") {
      if (!m.capabilities.image_generation) return false;
      if (m.providerType === "openrouter" && isFreeOpenRouterTextOnlyModel(m.id)) {
        return false;
      }
      return true;
    }
    if (capability === "document_analysis") {
      return m.capabilities.document_analysis === true;
    }
    return Boolean(m.capabilities[capability]);
  });
}

export function selectDefaultModelForCapability(
  models: UniversalModelRecord[],
  capability: UniversalCapabilityKey,
  options?: { strictFreeOnly?: boolean }
): UniversalModelRecord | null {
  const exact = filterModelsByCapability(models, capability, {
    freeOnly: options?.strictFreeOnly,
  }).filter((m) => m.isAvailable !== false);

  if (exact.length > 0) {
    const ranked = [...exact].sort((a, b) => {
      // 1. Live discovered models take precedence over template fallbacks
      const aDisc = a.discovered ? 1 : 0;
      const bDisc = b.discovered ? 1 : 0;
      if (aDisc !== bDisc) return bDisc - aDisc;

      // 2. For image_generation strict free mode, prefer verified free tier
      if (capability === "image_generation") {
        const aFree = a.pricingTier === "free" ? 1 : 0;
        const bFree = b.pricingTier === "free" ? 1 : 0;
        if (aFree !== bFree) return bFree - aFree;
      }

      // 3. Larger verified context window first for text/reasoning/vision
      const aCtx = typeof a.contextWindow === "number" ? a.contextWindow : 0;
      const bCtx = typeof b.contextWindow === "number" ? b.contextWindow : 0;
      if (aCtx !== bCtx) return bCtx - aCtx;

      return a.id.localeCompare(b.id);
    });
    return ranked[0];
  }

  // Only allow general chat fallback for reasoning if strictFreeOnly wasn't blocking and provider lacks dedicated reasoning flag
  if (capability === "reasoning") {
    const chatModels = filterModelsByCapability(models, "chat", {
      freeOnly: options?.strictFreeOnly,
    }).filter((m) => m.isAvailable !== false);
    return chatModels[0] || null;
  }

  return null;
}

export function searchUniversalCatalog(params: {
  uid: string;
  instances: UniversalProviderInstance[];
  query?: string;
  capability?: UniversalCapabilityKey | "all";
  instanceId?: string;
  freeOnly?: boolean;
  includeDisabled?: boolean;
}): Array<{ instance: UniversalProviderInstance; model: UniversalModelRecord }> {
  const q = (params.query || "").trim().toLowerCase();
  const results: Array<{
    instance: UniversalProviderInstance;
    model: UniversalModelRecord;
  }> = [];

  for (const instance of params.instances) {
    if (!params.includeDisabled && !instance.enabled) continue;
    if (params.instanceId && instance.instanceId !== params.instanceId) continue;

    let models = getMergedModelsForInstance(params.uid, instance);
    if (params.capability && params.capability !== "all") {
      models = filterModelsByCapability(models, params.capability, {
        freeOnly: params.freeOnly,
      });
    } else if (params.freeOnly) {
      models = models.filter((m) => m.pricingTier === "free");
    }

    for (const model of models) {
      if (q) {
        const hay =
          `${model.id} ${model.displayName} ${model.description || ""} ${instance.displayName} ${instance.providerType}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      results.push({ instance, model });
    }
  }

  return results;
}

function mapGeminiDiscoveredModel(
  raw: DiscoveredModel,
  instanceId: string
): UniversalModelRecord {
  const lower = raw.id.toLowerCase();
  const isImage = Boolean(raw.supportsImageGeneration) || lower.includes("image") || lower.includes("nano-banana");
  return {
    id: raw.id,
    displayName: raw.displayName || raw.id,
    providerType: "gemini",
    providerInstanceId: instanceId,
    description: raw.description,
    contextWindow: raw.contextWindow,
    maxOutputTokens: raw.outputTokenLimit,
    capabilities: {
      chat: Boolean(raw.compatible) && !isImage,
      reasoning: Boolean(raw.compatible && (raw.supportsThinking || lower.includes("thinking"))),
      image_generation: isImage,
      vision: Boolean(raw.supportsVision),
      stt: false,
      tts: lower.includes("tts"),
      video: Boolean(raw.compatible) && lower.startsWith("gemini-"),
      embeddings: false,
      document_analysis: Boolean(raw.supportsDocuments),
      streaming: Boolean(raw.compatible) && !isImage,
    },
    pricingTier: "server",
    pricingSummary: "Server-managed GEMINI_API_KEY",
    inputModalities: isImage ? ["text", "image"] : ["text", "image", "pdf", "video"],
    outputModalities: isImage ? ["image", "text"] : ["text"],
    discovered: true,
  };
}

async function discoverGeminiServerModels(
  instanceId: string,
  forceRefresh: boolean,
  signal?: AbortSignal
): Promise<UniversalModelRecord[]> {
  const { signal: combined, cleanup } = withTimeoutSignal(signal, 20_000);
  try {
    const [chatRes, imgRes] = await Promise.all([
      apiFetch(forceRefresh ? "/api/gemini/models?refresh=1" : "/api/gemini/models", {
        method: "GET",
        signal: combined,
      }),
      apiFetch("/api/gemini/image/status", {
        method: "GET",
        signal: combined,
      }).catch(() => null),
    ]);

    const records = new Map<string, UniversalModelRecord>();
    if (chatRes.ok) {
      const chatJson = (await chatRes.json().catch(() => ({}))) as {
        models?: DiscoveredModel[];
      };
      for (const m of chatJson.models || []) {
        if (!m?.id) continue;
        records.set(m.id, mapGeminiDiscoveredModel(m, instanceId));
      }
    }
    if (imgRes?.ok) {
      const imgJson = (await imgRes.json().catch(() => ({}))) as {
        discoveredImageModels?: string[];
      };
      for (const id of imgJson.discoveredImageModels || []) {
        if (!id || records.has(id)) continue;
        records.set(id, {
          id,
          displayName: id,
          providerType: "gemini",
          providerInstanceId: instanceId,
          capabilities: {
            chat: false,
            reasoning: false,
            image_generation: true,
            vision: true,
            stt: false,
            tts: false,
            video: false,
            embeddings: false,
            document_analysis: false,
            streaming: false,
          },
          pricingTier: "server",
          pricingSummary: "Server-managed Gemini Image model",
          inputModalities: ["text", "image"],
          outputModalities: ["image", "text"],
          discovered: true,
        });
      }
    }
    return Array.from(records.values());
  } finally {
    cleanup();
  }
}

async function discoverCustomHttpModels(params: {
  instance: UniversalProviderInstance;
  apiKey?: string;
  signal?: AbortSignal;
}): Promise<UniversalModelRecord[]> {
  const url = params.instance.customHttp?.modelsEndpointUrl?.trim();
  if (!url) return [];
  const { signal, cleanup } = withTimeoutSignal(params.signal, 15_000);
  try {
    const headers: Record<string, string> = {
      ...(params.instance.customHttp?.extraHeaders || {}),
    };
    const key = params.apiKey?.trim();
    if (key) {
      if (params.instance.customHttp?.authType === "header") {
        headers[params.instance.customHttp.authHeaderName?.trim() || "x-api-key"] = key;
      } else if (params.instance.customHttp?.authType !== "query") {
        headers.Authorization = `Bearer ${key}`;
      }
    }
    const res = await smartProviderFetch({
      url,
      method: "GET",
      headers,
      useProxy: true,
      signal,
    });
    if (!res.ok) return [];
    const json = await res.json().catch(() => null);
    const listCandidate =
      extractJsonPathValue(json, "data") ||
      extractJsonPathValue(json, "models") ||
      json;
    if (!Array.isArray(listCandidate)) return [];
    return listCandidate
      .map((entry) =>
        typeof entry === "string"
          ? { id: entry, displayName: entry }
          : entry && typeof entry === "object"
            ? {
                id: String((entry as { id?: string; name?: string }).id || (entry as { name?: string }).name || "").trim(),
                displayName: String((entry as { displayName?: string; name?: string; id?: string }).displayName || (entry as { name?: string }).name || (entry as { id?: string }).id || "").trim(),
              }
            : { id: "", displayName: "" }
      )
      .filter((m) => m.id.length > 0)
      .map((m) => ({
        id: m.id,
        displayName: m.displayName || m.id,
        providerType: params.instance.providerType,
        providerInstanceId: params.instance.instanceId,
        capabilities: { ...params.instance.capabilities },
        pricingTier: "unknown" as const,
        discovered: true,
      }));
  } finally {
    cleanup();
  }
}

export async function discoverInstanceModels(params: {
  uid: string;
  instance: UniversalProviderInstance;
  apiKey?: string;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<UniversalModelRecord[]> {
  const { uid, instance, apiKey, forceRefresh = false, signal } = params;

  const normalizedEndpoint = (instance.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
  const credentialFingerprint = computeCredentialFingerprint(apiKey, normalizedEndpoint);

  const existing = getStoredModelCatalogForScope(
    uid,
    instance.instanceId,
    normalizedEndpoint,
    credentialFingerprint
  );
  const existingExpiresAt = existing
    ? existing.expiresAtMs ?? existing.fetchedAtMs + CATALOG_TTL_MS
    : 0;

  if (
    !forceRefresh &&
    existing &&
    Array.isArray(existing.models) &&
    existing.models.length > 0 &&
    Date.now() < existingExpiresAt
  ) {
    return getMergedModelsForInstance(uid, instance, {
      endpoint: normalizedEndpoint,
      credentialFingerprint,
    });
  }

  let live: UniversalModelRecord[] = [];
  let discoveryError: unknown = null;
  try {
  if (instance.protocol === "gemini_direct" || instance.protocol === "gemini_server") {
    if (apiKey?.trim()) {
      live = await discoverDirectGeminiModels({
        baseUrl: instance.baseUrl,
        apiKey: apiKey.trim(),
        providerInstanceId: instance.instanceId,
        signal,
      });
    } else if (instance.protocol === "gemini_server") {
      live = await discoverGeminiServerModels(
        instance.instanceId,
        forceRefresh,
        signal
      );
    }
  } else if (instance.protocol === "openrouter") {
    live = await discoverOpenRouterModels({
      baseUrl: instance.baseUrl,
      apiKey,
      providerInstanceId: instance.instanceId,
      signal,
    });
  } else if (instance.protocol === "anthropic_messages") {
    if (apiKey?.trim()) {
      live = await discoverAnthropicModels({
        baseUrl: instance.baseUrl,
        apiKey: apiKey.trim(),
        providerInstanceId: instance.instanceId,
        signal,
      });
    }
  } else if (instance.protocol === "pollinations") {
    live = await discoverPollinationsImageModels({
      apiKey,
      providerInstanceId: instance.instanceId,
      signal,
    });
  } else if (instance.protocol === "elevenlabs_tts") {
    if (apiKey?.trim()) {
      live = await discoverElevenLabsVoices({
        baseUrl: instance.baseUrl,
        apiKey: apiKey.trim(),
        providerInstanceId: instance.instanceId,
        signal,
      });
    }
  } else if (instance.protocol === "custom_http") {
    live = await discoverCustomHttpModels({
      instance,
      apiKey,
      signal,
    });
  } else if (
    instance.protocol === "openai_chat" ||
    instance.protocol === "openai_responses" ||
    instance.protocol === "openai_images" ||
    instance.protocol === "huggingface_inference"
  ) {
    if (instance.baseUrl.trim()) {
      try {
        live = await discoverOpenAICompatibleModels({
          baseUrl: instance.baseUrl,
          apiKey,
          providerType: instance.providerType,
          providerInstanceId: instance.instanceId,
          providerName: instance.displayName,
          signal,
        });
      } catch (err) {
        // Some inference routers don't expose /models cleanly; keep curated fallback if it was just 404/405
        const status = (err as { statusCode?: number })?.statusCode;
        if (status !== 404 && status !== 405) {
          throw err;
        }
      }
    }
  } else if (instance.protocol === "cloudflare_workers_ai") {
    if (instance.accountId?.trim() && apiKey?.trim()) {
      const cfUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
        instance.accountId.trim()
      )}/ai/models/search?per_page=50`;
      const { signal: cfSig, cleanup } = withTimeoutSignal(signal, 15_000);
      try {
        const cfRes = await smartProviderFetch({
          url: cfUrl,
          method: "GET",
          headers: { Authorization: `Bearer ${apiKey.trim()}` },
          useProxy: true,
          signal: cfSig,
        });
        if (cfRes.ok) {
          const cfJson = (await cfRes.json().catch(() => ({}))) as {
            result?: Array<{
              name?: string;
              description?: string;
              task?: { name?: string };
            }>;
          };
          for (const item of cfJson.result || []) {
            const id = (item.name || "").trim();
            if (!id) continue;
            const taskName = (item.task?.name || "").toLowerCase();
            const isImg =
              taskName.includes("image") ||
              id.includes("flux") ||
              id.includes("stable-diffusion");
            const isChat = taskName.includes("text generation") || id.includes("llama") || id.includes("qwen");
            const isEmbed = taskName.includes("embedding") || id.includes("bge");
            live.push({
              id,
              displayName: id,
              providerType: "cloudflare",
              providerInstanceId: instance.instanceId,
              description: item.description?.slice(0, 180),
              capabilities: {
                chat: isChat,
                reasoning: isChat && (id.includes("r1") || id.includes("qwen") || id.includes("70b")),
                image_generation: isImg,
                vision: taskName.includes("image-to-text") || id.includes("vision"),
                stt: taskName.includes("speech") || id.includes("whisper"),
                tts: false,
                video: false,
                embeddings: isEmbed,
                document_analysis: isChat,
                streaming: isChat,
              },
              pricingTier: "free",
              pricingSummary: "10,000 free Neurons/day (Cloudflare Workers AI)",
              discovered: true,
            });
          }
        }
      } finally {
        cleanup();
      }
    }
  }

  } catch (err) {
    discoveryError = err;
    const rawMessage =
      err instanceof Error ? err.message : "Model catalog refresh failed.";
    const cleanMessage = sanitizeSecretString(rawMessage);
    recordModelCatalogRefreshError(uid, instance.instanceId, cleanMessage, {
      endpoint: normalizedEndpoint,
      credentialFingerprint,
    });
    // Preserve previous valid catalog ONLY for the matching credential & endpoint scope
    if (existing && Array.isArray(existing.models) && existing.models.length > 0) {
      return getMergedModelsForInstance(uid, instance, {
        endpoint: normalizedEndpoint,
        credentialFingerprint,
      });
    }
    throw err;
  }

  if (live.length > 0) {
    const previousModels =
      existing && Array.isArray(existing.models) ? existing.models : [];
    const diff = diffModelCatalogs(previousModels, live);
    const markedLive = live.map((m) => ({
      ...m,
      discovered: true,
      source: "discovered" as const,
      isAvailable: true,
    }));
    saveStoredModelCatalogForInstance(uid, instance.instanceId, markedLive, {
      endpoint: normalizedEndpoint,
      credentialFingerprint,
      ttlMs: CATALOG_TTL_MS,
      addedModelIds: diff.addedModelIds,
      removedModelIds: diff.removedModelIds,
    });
    return getMergedModelsForInstance(
      uid,
      {
        ...instance,
        discoveredModels: markedLive,
      },
      {
        endpoint: normalizedEndpoint,
        credentialFingerprint,
      }
    );
  }

  if (discoveryError && !existing) {
    throw discoveryError;
  }

  return getMergedModelsForInstance(uid, instance, {
    endpoint: normalizedEndpoint,
    credentialFingerprint,
  });
}

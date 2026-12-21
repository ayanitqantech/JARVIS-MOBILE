import type {
  CapabilitySupportFlags,
  UniversalCapabilityKey,
  UniversalModelRecord,
  UniversalProviderInstance,
} from "../../types/jarvis";
import type { ProviderChatMessage } from "../providers/types";
import type { FailureCategory } from "./routingEngine";

/**
 * Sentinel representing automatic request-time model selection.
 * An empty string, whitespace, or "auto" (case-insensitive) all mean Auto.
 */
export const AUTO_MODEL_ID = "auto";
export const MODEL_CATALOG_TTL_MS = 10 * 60 * 1000;
const MODEL_ERROR_BASE_COOLDOWN_MS = 25_000;
const MODEL_RATE_LIMIT_FALLBACK_COOLDOWN_MS = 60_000;
const MODEL_UNAVAILABLE_COOLDOWN_MS = 15 * 60_000;

export type DynamicCapabilityKey =
  | UniversalCapabilityKey
  | "image_understanding"
  | "image_editing"
  | "document_analysis"
  | "realtime_voice";

export interface ModelHealthSnapshot {
  uid: string;
  instanceId: string;
  credentialFingerprint: string;
  modelId: string;
  available: boolean;
  consecutiveFailures: number;
  cooldownUntilMs: number | null;
  lastErrorCategory: FailureCategory | null;
  lastErrorMessage: string | null;
  avgLatencyMs: number | null;
  lastLatencyMs: number | null;
  successCount: number;
  failureCount: number;
  lastUpdatedAtMs: number;
}

export interface ModelCatalogDiff {
  addedModelIds: string[];
  removedModelIds: string[];
  keptCount: number;
}

export interface RuntimeModelSelection {
  instanceId: string;
  providerLabel: string;
  modelId: string;
  isAuto: boolean;
  capability: string;
  latencyMs?: number;
  fallbackUsed?: boolean;
  selectedAtMs: number;
}

const modelHealthStore = new Map<string, ModelHealthSnapshot>();
const lastRuntimeSelectionByUid = new Map<
  string,
  Map<string, RuntimeModelSelection>
>();
const runtimeSelectionListeners = new Set<
  (uid: string, selection: RuntimeModelSelection) => void
>();

export function isAutoModelSelection(modelId?: string | null): boolean {
  if (!modelId) return true;
  const trimmed = modelId.trim().toLowerCase();
  return trimmed === "" || trimmed === AUTO_MODEL_ID || trimmed === "auto (recommended)";
}

/**
 * Produces a short, deterministic, non-reversible fingerprint from a credential + endpoint.
 * Never returns or embeds the raw API key.
 */
export function computeCredentialFingerprint(
  apiKey?: string | null,
  endpoint?: string | null
): string {
  const normEndpoint = (endpoint || "").trim().replace(/\/+$/, "").toLowerCase();
  const normKey = (apiKey || "").trim();
  const material = `${normEndpoint}|${normKey}`;
  // Dual 32-bit FNV-1a hashes to reduce collision probability without needing Node crypto
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < material.length; i += 1) {
    const code = material.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const keyTag = normKey ? "key" : "nokey";
  return `${keyTag}_${h1.toString(16).padStart(8, "0")}${h2
    .toString(16)
    .padStart(8, "0")}`;
}

function modelHealthKey(
  uid: string,
  instanceId: string,
  credentialFingerprint: string,
  modelId: string
): string {
  return `${uid}::${instanceId}::${credentialFingerprint}::${modelId}`;
}

export function getModelHealthSnapshot(
  uid: string,
  instanceId: string,
  credentialFingerprint: string,
  modelId: string
): ModelHealthSnapshot | null {
  return (
    modelHealthStore.get(
      modelHealthKey(uid, instanceId, credentialFingerprint, modelId)
    ) || null
  );
}

export function getModelHealthSnapshots(
  uid: string,
  instanceId?: string
): ModelHealthSnapshot[] {
  const prefix = `${uid}::`;
  const out: ModelHealthSnapshot[] = [];
  for (const [k, v] of modelHealthStore.entries()) {
    if (!k.startsWith(prefix)) continue;
    if (instanceId && v.instanceId !== instanceId) continue;
    out.push(v);
  }
  return out;
}

export function isModelEligibleNow(
  uid: string,
  instanceId: string,
  credentialFingerprint: string,
  modelId: string,
  nowMs: number = Date.now()
): boolean {
  const snap = getModelHealthSnapshot(
    uid,
    instanceId,
    credentialFingerprint,
    modelId
  );
  if (!snap) return true;
  if (snap.cooldownUntilMs !== null && snap.cooldownUntilMs > nowMs) {
    return false;
  }
  return true;
}

export function recordModelSuccess(params: {
  uid: string;
  instanceId: string;
  credentialFingerprint: string;
  modelId: string;
  latencyMs: number;
}): ModelHealthSnapshot {
  const { uid, instanceId, credentialFingerprint, modelId, latencyMs } = params;
  const key = modelHealthKey(uid, instanceId, credentialFingerprint, modelId);
  const now = Date.now();
  const prev = modelHealthStore.get(key);
  const validLatency = Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : 0;
  const nextCount = (prev?.successCount || 0) + 1;
  const avgLatencyMs =
    prev?.avgLatencyMs !== null && prev?.avgLatencyMs !== undefined
      ? Math.round(prev.avgLatencyMs * 0.65 + validLatency * 0.35)
      : Math.round(validLatency);

  const next: ModelHealthSnapshot = {
    uid,
    instanceId,
    credentialFingerprint,
    modelId,
    available: true,
    consecutiveFailures: 0,
    cooldownUntilMs: null,
    lastErrorCategory: null,
    lastErrorMessage: null,
    avgLatencyMs,
    lastLatencyMs: Math.round(validLatency),
    successCount: nextCount,
    failureCount: prev?.failureCount || 0,
    lastUpdatedAtMs: now,
  };
  modelHealthStore.set(key, next);
  return next;
}

export function recordModelFailure(params: {
  uid: string;
  instanceId: string;
  credentialFingerprint: string;
  modelId: string;
  category: FailureCategory;
  message: string;
  retryAfterMs?: number | null;
  nowMs?: number;
}): ModelHealthSnapshot {
  const {
    uid,
    instanceId,
    credentialFingerprint,
    modelId,
    category,
    message,
    retryAfterMs,
    nowMs = Date.now(),
  } = params;
  const key = modelHealthKey(uid, instanceId, credentialFingerprint, modelId);
  const prev = modelHealthStore.get(key);
  const consecutiveFailures = (prev?.consecutiveFailures || 0) + 1;

  let cooldownUntilMs: number | null = null;
  let available = true;

  if (category === "model_unavailable") {
    available = false;
    cooldownUntilMs = nowMs + MODEL_UNAVAILABLE_COOLDOWN_MS;
  } else if (category === "rate_limited") {
    const backoff =
      retryAfterMs && retryAfterMs > 0
        ? retryAfterMs
        : MODEL_RATE_LIMIT_FALLBACK_COOLDOWN_MS;
    cooldownUntilMs = nowMs + backoff;
  } else if (category === "server_error" || category === "timeout") {
    const scaled = Math.min(
      MODEL_ERROR_BASE_COOLDOWN_MS * Math.pow(2, Math.min(consecutiveFailures - 1, 3)),
      5 * 60_000
    );
    cooldownUntilMs = nowMs + scaled;
  }

  const next: ModelHealthSnapshot = {
    uid,
    instanceId,
    credentialFingerprint,
    modelId,
    available,
    consecutiveFailures,
    cooldownUntilMs,
    lastErrorCategory: category,
    lastErrorMessage: message.slice(0, 240),
    avgLatencyMs: prev?.avgLatencyMs ?? null,
    lastLatencyMs: prev?.lastLatencyMs ?? null,
    successCount: prev?.successCount || 0,
    failureCount: (prev?.failureCount || 0) + 1,
    lastUpdatedAtMs: nowMs,
  };
  modelHealthStore.set(key, next);
  return next;
}

export function resetModelHealth(
  uid: string,
  instanceId?: string,
  modelId?: string
): void {
  const prefix = `${uid}::`;
  for (const [k, v] of modelHealthStore.entries()) {
    if (!k.startsWith(prefix)) continue;
    if (instanceId && v.instanceId !== instanceId) continue;
    if (modelId && v.modelId !== modelId) continue;
    modelHealthStore.delete(k);
  }
}

/**
 * Estimates required context tokens conservatively from conversation text & attachments.
 */
export function estimateRequiredContextTokens(
  messages: ProviderChatMessage[],
  systemInstruction?: string
): number {
  let chars = (systemInstruction || "").length;
  let attachmentTokens = 0;

  for (const msg of messages) {
    chars += (msg.content || "").length + 16;
    if (Array.isArray(msg.attachments)) {
      for (const att of msg.attachments) {
        if (att.extractedText) {
          chars += att.extractedText.length;
        } else if (att.kind === "image") {
          attachmentTokens += 1200;
        } else if (att.mimeType === "application/pdf") {
          attachmentTokens += 4000;
        }
      }
    }
  }

  // ~4 characters per token + reserve 1024 tokens for model output
  return Math.ceil(chars / 4) + attachmentTokens + 1024;
}

/**
 * Strict capability check. Unknown/missing capability flags always default to false.
 */
export function modelSupportsCapability(
  model: UniversalModelRecord,
  capability: DynamicCapabilityKey
): boolean {
  const caps: Partial<CapabilitySupportFlags> = model.capabilities || {};
  if (model.isAvailable === false) return false;

  switch (capability) {
    case "chat":
      return caps.chat === true;
    case "reasoning":
      return caps.reasoning === true;
    case "vision":
      return caps.vision === true;
    case "image_understanding":
      return caps.image_understanding === true || caps.vision === true;
    case "image_generation":
      return caps.image_generation === true;
    case "image_editing":
      return caps.image_editing === true;
    case "document_analysis":
      return caps.document_analysis === true;
    case "stt":
      return caps.stt === true;
    case "tts":
      return caps.tts === true;
    case "realtime_voice":
      return caps.realtime_voice === true;
    case "video":
      return caps.video === true;
    case "embeddings":
      return caps.embeddings === true;
    default:
      return false;
  }
}

function parseVerifiedUnitCost(model: UniversalModelRecord): number | null {
  if (model.pricingTier === "free") return 0;
  const prompt = Number(model.promptPricePer1M);
  const completion = Number(model.completionPricePer1M);
  if (Number.isFinite(prompt) && prompt >= 0) {
    return prompt + (Number.isFinite(completion) && completion >= 0 ? completion : 0);
  }
  const img = Number(model.imagePrice);
  if (Number.isFinite(img) && img >= 0) {
    return img;
  }
  return null;
}

/**
 * Ranks all compatible discovered models for a specific request on an instance.
 * Never returns models that lack the required capability, exceed known context limits,
 * are marked unavailable, or are currently in cooldown.
 */
export function rankAndSelectModelsForRequest(params: {
  uid: string;
  instance: UniversalProviderInstance;
  credentialFingerprint: string;
  models: UniversalModelRecord[];
  capability: DynamicCapabilityKey;
  requiredContextTokens?: number;
  strictFreeOnly?: boolean;
  excludedModelIds?: Set<string>;
  allowReasoningChatFallback?: boolean;
  allowDocumentChatFallback?: boolean;
  nowMs?: number;
}): UniversalModelRecord[] {
  const {
    uid,
    instance,
    credentialFingerprint,
    models,
    capability,
    requiredContextTokens = 0,
    strictFreeOnly = false,
    excludedModelIds,
    allowReasoningChatFallback = false,
    allowDocumentChatFallback = false,
    nowMs = Date.now(),
  } = params;

  const filterPool = (cap: DynamicCapabilityKey) =>
    models.filter((m) => {
      if (!m?.id) return false;
      if (excludedModelIds?.has(m.id)) return false;
      if (m.isAvailable === false) return false;
      if (strictFreeOnly && m.pricingTier !== "free") return false;
      if (!modelSupportsCapability(m, cap)) return false;
      if (
        m.providerType === "openrouter" &&
        cap === "image_generation" &&
        (m.id.toLowerCase() === "openrouter/free" || m.id.toLowerCase().endsWith(":free"))
      ) {
        return false;
      }
      if (
        requiredContextTokens > 0 &&
        typeof m.contextWindow === "number" &&
        m.contextWindow > 0 &&
        m.contextWindow < requiredContextTokens
      ) {
        return false;
      }
      if (
        !isModelEligibleNow(
          uid,
          instance.instanceId,
          credentialFingerprint,
          m.id,
          nowMs
        )
      ) {
        return false;
      }
      return true;
    });

  let candidates = filterPool(capability);
  if (candidates.length === 0 && capability === "reasoning" && allowReasoningChatFallback) {
    candidates = filterPool("chat");
  }
  if (
    candidates.length === 0 &&
    capability === "document_analysis" &&
    allowDocumentChatFallback
  ) {
    candidates = filterPool("chat");
  }

  // Deduplicate by ID preserving discovered records
  const byId = new Map<string, UniversalModelRecord>();
  for (const m of candidates) {
    const prev = byId.get(m.id);
    if (!prev || (m.discovered && !prev.discovered)) {
      byId.set(m.id, m);
    }
  }
  const unique = Array.from(byId.values());

  unique.sort((a, b) => {
    // 1. Live discovered models strictly precede offline/template entries
    const aDisc = a.discovered ? 1 : 0;
    const bDisc = b.discovered ? 1 : 0;
    if (aDisc !== bDisc) return bDisc - aDisc;

    // 2. Verified streaming support slightly preferred for chat/reasoning when tied
    const aHealth = getModelHealthSnapshot(
      uid,
      instance.instanceId,
      credentialFingerprint,
      a.id
    );
    const bHealth = getModelHealthSnapshot(
      uid,
      instance.instanceId,
      credentialFingerprint,
      b.id
    );

    // 3. Lower consecutive failures first
    const aFail = aHealth?.consecutiveFailures || 0;
    const bFail = bHealth?.consecutiveFailures || 0;
    if (aFail !== bFail) return aFail - bFail;

    // 4. Verified cost (free / cheaper first when known)
    const aCost = parseVerifiedUnitCost(a);
    const bCost = parseVerifiedUnitCost(b);
    if (aCost !== null && bCost !== null && aCost !== bCost) {
      return aCost - bCost;
    }
    if (aCost === 0 && bCost !== 0) return -1;
    if (bCost === 0 && aCost !== 0) return 1;

    // 5. Measured response latency (lower is better)
    const aLat = aHealth?.avgLatencyMs;
    const bLat = bHealth?.avgLatencyMs;
    if (
      aLat !== null &&
      aLat !== undefined &&
      bLat !== null &&
      bLat !== undefined &&
      aLat !== bLat
    ) {
      return aLat - bLat;
    }

    // 6. Larger verified context window
    const aCtx = typeof a.contextWindow === "number" ? a.contextWindow : 0;
    const bCtx = typeof b.contextWindow === "number" ? b.contextWindow : 0;
    if (aCtx !== bCtx) return bCtx - aCtx;

    // 7. Stable alphabetical tie-break
    return a.id.localeCompare(b.id);
  });

  return unique;
}

/**
 * Computes added/removed models between a previous discovered catalog and a fresh one.
 */
export function diffModelCatalogs(
  previousModels: UniversalModelRecord[],
  freshModels: UniversalModelRecord[]
): ModelCatalogDiff {
  const prevSet = new Set(previousModels.map((m) => m.id));
  const freshSet = new Set(freshModels.map((m) => m.id));

  const addedModelIds: string[] = [];
  for (const id of freshSet) {
    if (!prevSet.has(id)) addedModelIds.push(id);
  }

  const removedModelIds: string[] = [];
  for (const id of prevSet) {
    if (!freshSet.has(id)) removedModelIds.push(id);
  }

  let keptCount = 0;
  for (const id of freshSet) {
    if (prevSet.has(id)) keptCount += 1;
  }

  return { addedModelIds, removedModelIds, keptCount };
}

export function recordLastRuntimeSelection(
  uid: string,
  capability: string,
  selection: Omit<RuntimeModelSelection, "capability" | "selectedAtMs">
): RuntimeModelSelection {
  const full: RuntimeModelSelection = {
    ...selection,
    capability,
    selectedAtMs: Date.now(),
  };
  let byCap = lastRuntimeSelectionByUid.get(uid);
  if (!byCap) {
    byCap = new Map<string, RuntimeModelSelection>();
    lastRuntimeSelectionByUid.set(uid, byCap);
  }
  byCap.set(capability, full);
  if (
    capability === "chat" ||
    capability === "reasoning" ||
    capability === "vision" ||
    capability === "document_analysis"
  ) {
    byCap.set("__latest_text__", full);
  }
  runtimeSelectionListeners.forEach((fn) => {
    try {
      fn(uid, full);
    } catch {
      // ignore subscriber errors
    }
  });
  return full;
}

export function getLastRuntimeSelection(
  uid: string,
  capability: string = "__latest_text__"
): RuntimeModelSelection | null {
  return lastRuntimeSelectionByUid.get(uid)?.get(capability) || null;
}

export function subscribeRuntimeModelSelection(
  listener: (uid: string, selection: RuntimeModelSelection) => void
): () => void {
  runtimeSelectionListeners.add(listener);
  return () => {
    runtimeSelectionListeners.delete(listener);
  };
}

import type {
  BuiltInProviderId,
  ImageAspectRatio,
  ManagedSlotHealthStatus,
  UniversalModelRecord,
  UniversalProviderInstance,
} from "../../types/jarvis";
import { apiFetch } from "../apiClient";
import {
  executeAnthropicMessages,
  discoverAnthropicModels,
} from "../providers/adapters/anthropicAdapter";
import {
  discoverDirectGeminiModels,
  executeDirectGeminiChat,
  executeDirectGeminiImageGeneration,
} from "../providers/adapters/geminiDirectAdapter";
import {
  buildOpenAIMessageContent,
  discoverOpenAICompatibleModels,
  executeOpenAICompatibleChat,
  executeOpenAICompatibleImageGen,
  isOpenAIReasoningModel,
  parseOpenAICompatibleModelsPayload,
  resolveOpenAIEndpointUrl,
  type OpenAIModelsPayload,
} from "../providers/adapters/openaiCompatibleAdapter";
import {
  discoverOpenRouterModels,
  executeOpenRouterChat,
  generateOpenRouterImage,
} from "../providers/adapters/openRouterAdapter";
import {
  executeCloudflareWorkersChat,
  generatePollinationsImage,
} from "../providers/adapters/pollinationsHfCustomAdapter";
import {
  ProviderRequestError,
  type GenerateResponseOptions,
  type ProviderChatMessage,
} from "../providers/types";
import {
  consumeSseStream,
  withTimeoutSignal,
} from "../providers/universalHttp";
import { extractDocumentedRateLimitHeaders } from "../quotaManager";
import type { CentralCapabilityKey } from "../routing/capabilityRegistry";
import {
  computeCredentialFingerprint,
  estimateRequiredContextTokens,
  MODEL_CATALOG_TTL_MS,
  rankAndSelectModelsForRequest,
  recordModelFailure,
  recordModelSuccess,
} from "../routing/dynamicModelRouter";
import {
  classifyRoutingFailure,
  createSafeStreamGuard,
} from "../routing/routingEngine";
import { sanitizeSecretString } from "../secureKeyStorage";
import {
  decodeManagedKeyValue,
  getAllManagedSecretsForRedaction,
  getManagedProviderConfigs,
  MANAGED_CAPABILITY_ROUTING_ORDER,
  type ManagedKeySlotConfig,
  type ManagedProviderConfig,
} from "./managedConfig";
import {
  checkManagedRequestAllowed,
  enforceManagedOutputCharLimit,
  recordManagedRequestOutcome,
} from "./managedUsageService";

const MANAGED_NAMESPACE_UID = "__jarvis_managed_pool__";
const SLOT_SERVER_BASE_COOLDOWN_MS = 30_000;
const SLOT_MAX_COOLDOWN_MS = 5 * 60_000;
const PROVIDER_CIRCUIT_THRESHOLD = 2;

interface ManagedSlotHealthRecord {
  status: ManagedSlotHealthStatus;
  consecutiveFailures: number;
  cooldownUntilMs: number | null;
  lastUpdatedAtMs: number;
}

interface ManagedProviderCircuitRecord {
  consecutiveFailures: number;
  openUntilMs: number | null;
}

interface ManagedCatalogCacheEntry {
  fetchedAtMs: number;
  expiresAtMs: number;
  endpoint: string;
  credentialFingerprint: string;
  models: UniversalModelRecord[];
}

const slotHealthMap = new Map<string, ManagedSlotHealthRecord>();
const providerCircuitMap = new Map<string, ManagedProviderCircuitRecord>();
const managedCatalogCache = new Map<string, ManagedCatalogCacheEntry>();

function slotKey(providerId: BuiltInProviderId, slotId: string): string {
  return `${providerId}::${slotId}`;
}

function catalogKey(
  providerId: BuiltInProviderId,
  credFp: string
): string {
  return `${providerId}::${credFp}`;
}

export function resetManagedPoolHealthForTests(): void {
  slotHealthMap.clear();
  providerCircuitMap.clear();
  managedCatalogCache.clear();
}

export function redactManagedSecrets(input: string): string {
  let clean = sanitizeSecretString(input || "");
  for (const secret of getAllManagedSecretsForRedaction()) {
    if (secret && clean.includes(secret)) {
      clean = clean.split(secret).join("[REDACTED]");
    }
  }
  return clean;
}

function isManagedSlotEligible(
  providerId: BuiltInProviderId,
  slotId: string,
  nowMs: number = Date.now()
): boolean {
  const rec = slotHealthMap.get(slotKey(providerId, slotId));
  if (!rec) return true;
  if (rec.status === "invalid" || rec.status === "forbidden") {
    return false;
  }
  if (rec.cooldownUntilMs !== null && rec.cooldownUntilMs > nowMs) {
    return false;
  }
  return true;
}

function recordManagedSlotSuccess(
  providerId: BuiltInProviderId,
  slotId: string
): void {
  slotHealthMap.set(slotKey(providerId, slotId), {
    status: "healthy",
    consecutiveFailures: 0,
    cooldownUntilMs: null,
    lastUpdatedAtMs: Date.now(),
  });
  providerCircuitMap.set(providerId, {
    consecutiveFailures: 0,
    openUntilMs: null,
  });
}

function recordManagedSlotFailure(
  providerId: BuiltInProviderId,
  slotId: string,
  classified: ReturnType<typeof classifyRoutingFailure>,
  nowMs: number = Date.now()
): void {
  const key = slotKey(providerId, slotId);
  const prev = slotHealthMap.get(key);
  const consecutiveFailures = (prev?.consecutiveFailures || 0) + 1;

  let status: ManagedSlotHealthStatus = "error";
  let cooldownUntilMs: number | null = null;

  if (classified.category === "invalid_credentials") {
    status = "invalid";
  } else if (classified.category === "forbidden") {
    status = "forbidden";
  } else if (classified.category === "rate_limited") {
    status = "rate_limited";
    cooldownUntilMs = nowMs + Math.max(5_000, classified.retryAfterMs ?? 45_000);
  } else if (
    classified.category === "server_error" ||
    classified.category === "timeout" ||
    classified.category === "network"
  ) {
    status = "error";
    const scaled = Math.min(
      SLOT_SERVER_BASE_COOLDOWN_MS * Math.pow(2, Math.min(consecutiveFailures - 1, 3)),
      SLOT_MAX_COOLDOWN_MS
    );
    cooldownUntilMs = nowMs + scaled;
  }

  slotHealthMap.set(key, {
    status,
    consecutiveFailures,
    cooldownUntilMs,
    lastUpdatedAtMs: nowMs,
  });
}

function isManagedProviderCircuitOpen(
  providerId: BuiltInProviderId,
  nowMs: number = Date.now()
): boolean {
  const rec = providerCircuitMap.get(providerId);
  if (!rec || rec.openUntilMs === null) return false;
  return rec.openUntilMs > nowMs;
}

function recordManagedProviderFailure(
  providerId: BuiltInProviderId,
  classified: ReturnType<typeof classifyRoutingFailure>,
  nowMs: number = Date.now()
): void {
  if (
    classified.category !== "server_error" &&
    classified.category !== "timeout" &&
    classified.category !== "network"
  ) {
    return;
  }
  const prev = providerCircuitMap.get(providerId);
  const consecutiveFailures = (prev?.consecutiveFailures || 0) + 1;
  let openUntilMs = prev?.openUntilMs ?? null;
  if (consecutiveFailures >= PROVIDER_CIRCUIT_THRESHOLD) {
    const exp = Math.min(consecutiveFailures - PROVIDER_CIRCUIT_THRESHOLD, 3);
    openUntilMs = nowMs + Math.min(SLOT_SERVER_BASE_COOLDOWN_MS * Math.pow(2, exp), SLOT_MAX_COOLDOWN_MS);
  }
  providerCircuitMap.set(providerId, { consecutiveFailures, openUntilMs });
}

function isWorkerManagedProvider(cfg: ManagedProviderConfig): boolean {
  return cfg.authMode === "worker" && Boolean(cfg.baseUrl);
}

function isMissingSessionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  return (
    msg.includes("please log in or continue as guest") ||
    msg.includes("no active account session") ||
    msg.includes("session ended")
  );
}

function recordManagedWorkerRateLimit(
  providerId: BuiltInProviderId,
  retryAfterMs?: number | null,
  nowMs: number = Date.now()
): void {
  providerCircuitMap.set(providerId, {
    consecutiveFailures: 0,
    openUntilMs: nowMs + Math.max(5_000, retryAfterMs ?? 45_000),
  });
}

function toSyntheticInstance(cfg: ManagedProviderConfig): UniversalProviderInstance {
  return {
    instanceId: `managed_${cfg.providerId}`,
    providerType: cfg.providerId,
    displayName: "JARVIS",
    enabled: cfg.enabled,
    protocol: cfg.protocol,
    baseUrl: cfg.baseUrl,
    accountId: cfg.accountId,
    requiresApiKey: !isWorkerManagedProvider(cfg),
    capabilities: {
      chat: Boolean(cfg.capabilities.chat),
      reasoning: Boolean(cfg.capabilities.reasoning),
      vision: Boolean(cfg.capabilities.vision),
      image_understanding: Boolean(cfg.capabilities.image_understanding ?? cfg.capabilities.vision),
      image_generation: Boolean(cfg.capabilities.image_generation),
      image_editing: Boolean(cfg.capabilities.image_editing),
      document_analysis: Boolean(cfg.capabilities.document_analysis),
      stt: Boolean(cfg.capabilities.stt),
      tts: Boolean(cfg.capabilities.tts),
      realtime_voice: Boolean(cfg.capabilities.realtime_voice),
      video: false,
      embeddings: Boolean(cfg.capabilities.embeddings),
    },
    keySlots: [],
    activeSlotId: "slot_1",
    discoveredModels: [],
    lastModelRefreshMs: null,
    connectionStatus: "configured",
    lastStatusMessage: "",
    createdAtMs: 0,
    updatedAtMs: 0,
  };
}

function buildOrderedManagedCandidates(
  capability: CentralCapabilityKey,
  nowMs: number = Date.now()
): ManagedProviderConfig[] {
  const configs = getManagedProviderConfigs();
  const preferredOrder = MANAGED_CAPABILITY_ROUTING_ORDER[capability] || [];
  const orderMap = new Map(preferredOrder.map((id, i) => [id, i]));

  const eligible = configs.filter((cfg) => {
    if (!cfg.enabled || !cfg.capabilities[capability]) return false;
    if (isManagedProviderCircuitOpen(cfg.providerId, nowMs)) return false;
    if (isWorkerManagedProvider(cfg)) {
      return true;
    }
    if (cfg.keySlots.length === 0) return false;
    return cfg.keySlots.some((s) =>
      isManagedSlotEligible(cfg.providerId, s.slotId, nowMs)
    );
  });

  // Sort by capability task preference first, then provider priority
  return [...eligible].sort((a, b) => {
    const aRank = orderMap.has(a.providerId) ? orderMap.get(a.providerId)! : 999;
    const bRank = orderMap.has(b.providerId) ? orderMap.get(b.providerId)! : 999;
    if (aRank !== bRank) return aRank - bRank;
    return a.priority - b.priority;
  });
}

function logManagedDiagnostic(
  stage: "models" | "chat" | "catalog",
  details: {
    category: string;
    statusCode?: number;
    reason: string;
  }
): void {
  const origin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "non-browser";
  console.warn("[JARVIS Managed AI]", {
    stage,
    category: details.category,
    statusCode: details.statusCode ?? null,
    origin,
    reason: redactManagedSecrets(details.reason).slice(0, 220),
  });
}

function buildWorkerResponseError(
  status: number,
  rawPayload: unknown,
  fallbackMessage: string,
  headers?: Headers | null
): ProviderRequestError {
  let apiMessage = "";
  let declaredErrorType = "";
  let isMaintenance = false;
  if (typeof rawPayload === "string") {
    apiMessage = rawPayload;
  } else if (rawPayload && typeof rawPayload === "object") {
    const obj = rawPayload as Record<string, unknown>;
    if (obj.maintenance === true) {
      isMaintenance = true;
    }
    if (typeof obj.errorType === "string") {
      declaredErrorType = obj.errorType;
    }
    const nestedErr = obj.error as Record<string, unknown> | string | undefined;
    if (typeof nestedErr === "string") {
      apiMessage = nestedErr;
    } else if (nestedErr && typeof nestedErr === "object") {
      apiMessage = String(nestedErr.message || nestedErr.error || "");
    } else if (typeof obj.message === "string") {
      apiMessage = obj.message;
    }
  }

  const sanitized = redactManagedSecrets(
    apiMessage ||
      (isMaintenance
        ? "JARVIS AI is currently undergoing scheduled maintenance. Please try again shortly."
        : fallbackMessage)
  );
  const errorType: ProviderRequestError["errorType"] =
    declaredErrorType === "auth" ||
    declaredErrorType === "quota" ||
    declaredErrorType === "model" ||
    declaredErrorType === "network" ||
    declaredErrorType === "unsupported" ||
    declaredErrorType === "other"
      ? declaredErrorType
      : status === 401 || status === 403
        ? "auth"
        : status === 429
          ? "quota"
          : status === 404
            ? "model"
            : status === 400 || status === 413 || status === 415 || status === 422
              ? "unsupported"
              : "other";

  const err = new ProviderRequestError(sanitized, {
    errorType,
    statusCode: status,
    retryAfterHeader: headers?.get("retry-after") ?? null,
    rateLimitHeaders: extractDocumentedRateLimitHeaders(headers),
  });
  if (isMaintenance) {
    (err as ProviderRequestError & { maintenance?: boolean }).maintenance = true;
  }
  return err;
}

function formatWorkerAuthError(
  classified: ReturnType<typeof classifyRoutingFailure>
): string {
  if (classified.category === "invalid_credentials") {
    return "Your sign-in session expired or could not be verified. Please sign in again and retry.";
  }
  if (/origin not allowed/i.test(classified.message)) {
    return "This app origin is not allowed by JARVIS AI (HTTP 403). Add this origin to the Worker CORS allowlist and redeploy.";
  }
  return "JARVIS AI denied access for this account. Please verify your email or switch to Personal AI (BYOK) in Settings.";
}

function formatWorkerFailureDetail(
  classified: ReturnType<typeof classifyRoutingFailure>,
  stage: "models" | "chat"
): string {
  const cleanMsg = redactManagedSecrets(classified.message || "");
  if (classified.category === "rate_limited") {
    return "JARVIS AI is temporarily busy (rate limited). Please retry shortly or switch to Personal AI (BYOK) in Settings.";
  }
  if (classified.category === "network") {
    return `Unable to reach JARVIS AI during ${stage === "models" ? "model discovery" : "chat request"} (network or CORS blocked). Ensure this app origin is allowed on the deployed Worker and retry.`;
  }
  if (classified.category === "timeout") {
    return `JARVIS AI timed out during ${stage === "models" ? "model discovery" : "chat request"}. Please retry shortly.`;
  }
  if (classified.statusCode && cleanMsg) {
    return `${cleanMsg} (HTTP ${classified.statusCode})`;
  }
  return cleanMsg || "JARVIS AI is temporarily unavailable. Please retry shortly.";
}

async function discoverManagedWorkerModels(params: {
  cfg: ManagedProviderConfig;
  signal?: AbortSignal;
}): Promise<UniversalModelRecord[]> {
  const { cfg } = params;
  const url = resolveOpenAIEndpointUrl(cfg.baseUrl, "/models");
  const { signal, cleanup } = withTimeoutSignal(params.signal, 18_000);
  try {
    // Call apiFetch() directly so Firebase ID tokens are attached and
    // network/CORS errors never fall back to /api/providers/proxy.
    const res = await apiFetch(url, {
      method: "GET",
      signal,
    });
    const payload = (await res.json().catch(() => ({}))) as OpenAIModelsPayload;
    if (!res.ok) {
      throw buildWorkerResponseError(
        res.status,
        payload,
        "Failed to discover JARVIS models.",
        res.headers
      );
    }
    return parseOpenAICompatibleModelsPayload({
      payload,
      providerType: cfg.providerId,
      providerInstanceId: `managed_${cfg.providerId}`,
    });
  } finally {
    cleanup();
  }
}

async function executeManagedWorkerChat(params: {
  cfg: ManagedProviderConfig;
  modelId: string;
  messages: ProviderChatMessage[];
  systemInstruction: string;
  signal?: AbortSignal;
  options?: GenerateResponseOptions;
}): Promise<{
  reply: string;
  modelId: string;
  rateLimitHeaders: Record<string, string> | null;
}> {
  const { cfg, modelId, messages, systemInstruction, options } = params;
  const url = resolveOpenAIEndpointUrl(cfg.baseUrl, "/chat/completions");
  const streamRequested = Boolean(options?.onStreamText);

  const requestBody: Record<string, unknown> = {
    model: modelId,
    messages: [
      { role: "system", content: systemInstruction },
      ...messages.map((m) => ({
        role: m.role,
        content: buildOpenAIMessageContent(m),
      })),
    ],
    ...(isOpenAIReasoningModel(modelId) ? {} : { temperature: 0.7 }),
    ...(streamRequested ? { stream: true } : {}),
  };

  const { signal, cleanup } = withTimeoutSignal(params.signal, 55_000);
  try {
    // Call apiFetch() directly so Firebase ID tokens are attached, 401 refreshes once,
    // and standalone APK/IPA builds never fall back to /api/providers/proxy.
    const res = await apiFetch(url, {
      method: "POST",
      body: JSON.stringify(requestBody),
      signal,
    });

    const rateLimitHeaders = extractDocumentedRateLimitHeaders(res.headers);

    if (!res.ok) {
      const errBody = await res.json().catch(async () => await res.text().catch(() => ""));
      throw buildWorkerResponseError(
        res.status,
        errBody,
        "JARVIS AI request failed.",
        res.headers
      );
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/event-stream") && res.body) {
      let accumulated = "";
      await consumeSseStream(res.body, signal, (evt) => {
        if (!evt.data || evt.data === "[DONE]") return;
        try {
          const parsed = JSON.parse(evt.data) as Record<string, unknown>;
          const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
          const delta = (
            choices[0] as { delta?: { content?: string } } | undefined
          )?.delta;
          const textDelta = typeof delta?.content === "string" ? delta.content : "";
          if (textDelta) {
            accumulated += textDelta;
            options?.onStreamText?.(accumulated, textDelta);
          }
        } catch {
          // Ignore malformed keepalive SSE chunk
        }
      });

      const finalReply = accumulated.trim();
      if (!finalReply) {
        throw new ProviderRequestError("JARVIS stream completed without output.", {
          errorType: "other",
          rateLimitHeaders,
        });
      }
      return { reply: finalReply, modelId, rateLimitHeaders };
    }

    const payload = (await res.json().catch(() => ({}))) as {
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; text?: string }> | null;
        };
      }>;
    };
    const msgContent = payload.choices?.[0]?.message?.content;
    const reply =
      typeof msgContent === "string"
        ? msgContent
        : Array.isArray(msgContent)
          ? msgContent.map((p) => p.text || "").join("")
          : "";

    const cleanReply = reply.trim();
    if (!cleanReply) {
      throw new ProviderRequestError("JARVIS returned an empty response. Please retry.", {
        errorType: "other",
        rateLimitHeaders,
      });
    }
    options?.onStreamText?.(cleanReply, cleanReply);
    return { reply: cleanReply, modelId, rateLimitHeaders };
  } finally {
    cleanup();
  }
}

async function discoverManagedModels(params: {
  cfg: ManagedProviderConfig;
  apiKey: string;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<UniversalModelRecord[]> {
  const { cfg, apiKey, forceRefresh = false, signal } = params;
  const isWorker = isWorkerManagedProvider(cfg);
  const credFp = computeCredentialFingerprint(isWorker ? "" : apiKey, cfg.baseUrl);
  const key = catalogKey(cfg.providerId, credFp);
  const now = Date.now();
  const cached = managedCatalogCache.get(key);

  if (!forceRefresh && cached && cached.expiresAtMs > now && cached.models.length > 0) {
    return cached.models;
  }

  let models: UniversalModelRecord[] = [];
  if (isWorker) {
    models = await discoverManagedWorkerModels({ cfg, signal });
  } else if (cfg.protocol === "gemini_direct") {
    models = await discoverDirectGeminiModels({
      baseUrl: cfg.baseUrl,
      apiKey,
      providerInstanceId: `managed_${cfg.providerId}`,
      signal,
    });
  } else if (cfg.protocol === "openrouter") {
    models = await discoverOpenRouterModels({
      baseUrl: cfg.baseUrl,
      apiKey,
      providerInstanceId: `managed_${cfg.providerId}`,
      signal,
    });
  } else if (cfg.protocol === "anthropic_messages") {
    models = await discoverAnthropicModels({
      baseUrl: cfg.baseUrl,
      apiKey,
      providerInstanceId: `managed_${cfg.providerId}`,
      signal,
    });
  } else if (cfg.protocol === "openai_chat" || cfg.protocol === "openai_responses") {
    models = await discoverOpenAICompatibleModels({
      baseUrl: cfg.baseUrl,
      apiKey,
      providerType: cfg.providerId,
      providerInstanceId: `managed_${cfg.providerId}`,
      providerName: "JARVIS",
      signal,
    });
  } else if (cached) {
    return cached.models;
  }

  if (models.length > 0) {
    managedCatalogCache.set(key, {
      fetchedAtMs: now,
      expiresAtMs: now + MODEL_CATALOG_TTL_MS,
      endpoint: cfg.baseUrl,
      credentialFingerprint: credFp,
      models,
    });
    return models;
  }

  return cached?.models || [];
}

function getManagedSlotsOrdered(
  cfg: ManagedProviderConfig,
  nowMs: number = Date.now()
): Array<{ slot: ManagedKeySlotConfig; apiKey: string }> {
  if (isWorkerManagedProvider(cfg)) {
    return [
      {
        slot: {
          slotId: "worker",
          priority: 1,
          rawOrObfuscatedKey: "",
          enabled: true,
        },
        apiKey: "",
      },
    ];
  }
  return [...cfg.keySlots]
    .sort((a, b) => a.priority - b.priority)
    .filter((s) => isManagedSlotEligible(cfg.providerId, s.slotId, nowMs))
    .map((slot) => ({
      slot,
      apiKey: decodeManagedKeyValue(slot.rawOrObfuscatedKey),
    }))
    .filter((entry) => entry.apiKey.length > 0);
}

/**
 * Executes a Managed AI text/reasoning/vision/document request with strict isolation
 * from Personal BYOK credentials, up to 5-key rotation per provider, provider failover,
 * dynamic model discovery, usage limit enforcement, and anonymized JARVIS identity.
 */
export async function executeManagedTextCapability(params: {
  uid: string;
  threadId?: string;
  capability: "chat" | "reasoning" | "vision" | "document_analysis";
  messages: ProviderChatMessage[];
  systemInstruction: string;
  signal?: AbortSignal;
  onStreamText?: (accumulatedText: string, deltaText: string) => void;
}): Promise<{
  reply: string;
  providerId: "jarvis_managed";
  modelId: "";
  providerLabel: "JARVIS";
  fallbackUsed: boolean;
}> {
  const { uid, threadId, capability, messages, systemInstruction, signal, onStreamText } = params;
  const inputChars = messages.reduce((sum, m) => sum + (m.content?.length || 0), 0);

  const check = checkManagedRequestAllowed({ uid, threadId, inputChars });
  if (!check.allowed) {
    throw new Error(check.reason || "JARVIS AI request limit reached.");
  }

  const candidates = buildOrderedManagedCandidates(capability);
  if (candidates.length === 0) {
    recordManagedRequestOutcome({
      uid,
      threadId,
      success: false,
      inputChars,
      outputChars: 0,
    });
    throw new Error(
      "JARVIS AI is temporarily unavailable. Please try again shortly or switch to Personal AI (BYOK) in Settings."
    );
  }

  const requiredContextTokens = estimateRequiredContextTokens(messages, systemInstruction);
  let lastErrorWasPartialStream = false;
  let lastWorkerAuthError: string | null = null;
  let lastWorkerFailureDetail: string | null = null;

  for (let pIdx = 0; pIdx < candidates.length; pIdx += 1) {
    const cfg = candidates[pIdx];
    const isWorker = isWorkerManagedProvider(cfg);
    const synthInst = toSyntheticInstance(cfg);
    const slots = getManagedSlotsOrdered(cfg);
    if (slots.length === 0) continue;

    for (const { slot, apiKey } of slots) {
      const credFp = computeCredentialFingerprint(isWorker ? "" : apiKey, cfg.baseUrl);
      const streamGuard = createSafeStreamGuard(onStreamText);

      let models: UniversalModelRecord[] = [];
      try {
        models = await discoverManagedModels({ cfg, apiKey, signal });
      } catch (discErr) {
        const discClassified = classifyRoutingFailure(discErr);
        if (discClassified.category === "cancelled") throw discErr;
        if (isWorker) {
          logManagedDiagnostic("models", {
            category: discClassified.category,
            statusCode: discClassified.statusCode,
            reason: discClassified.message,
          });
        }
        if (isWorker && isMissingSessionError(discErr)) {
          lastWorkerAuthError = (discErr as Error).message;
          continue;
        }
        if (discClassified.category === "invalid_credentials" || discClassified.category === "forbidden") {
          if (isWorker) {
            // One user's Firebase 401/403 must never disable the shared Worker backend.
            lastWorkerAuthError = formatWorkerAuthError(discClassified);
          } else {
            recordManagedSlotFailure(cfg.providerId, slot.slotId, discClassified);
          }
          continue;
        }
        if (isWorker) {
          lastWorkerFailureDetail = formatWorkerFailureDetail(discClassified, "models");
          if (discClassified.category === "rate_limited") {
            recordManagedWorkerRateLimit(cfg.providerId, discClassified.retryAfterMs);
          }
        }
        // Keep trying with any cached catalog
        const cached = managedCatalogCache.get(catalogKey(cfg.providerId, credFp));
        models = cached?.models || [];
      }

      const ranked = rankAndSelectModelsForRequest({
        uid: MANAGED_NAMESPACE_UID,
        instance: synthInst,
        credentialFingerprint: credFp,
        models,
        capability: capability === "document_analysis" ? "document_analysis" : capability,
        requiredContextTokens,
        strictFreeOnly: false,
        allowReasoningChatFallback: capability === "reasoning",
        allowDocumentChatFallback: capability === "document_analysis",
      });
      const candidateModels = ranked.map((m) => m.id).slice(0, 5);
      if (candidateModels.length === 0) {
        if (isWorker && !lastWorkerAuthError && !lastWorkerFailureDetail) {
          logManagedDiagnostic("catalog", {
            category: "empty_catalog",
            reason: `Worker returned ${models.length} models but none matched capability=${capability}`,
          });
          lastWorkerFailureDetail =
            "No compatible JARVIS AI models were returned for this request. Please retry shortly.";
        }
        continue;
      }

      let refreshedOn404 = false;
      const attemptedModels = new Set<string>();

      for (let mIdx = 0; mIdx < candidateModels.length; mIdx += 1) {
        const modelToUse = candidateModels[mIdx];
        if (attemptedModels.has(modelToUse)) continue;
        attemptedModels.add(modelToUse);

        const startMs = Date.now();
        const execOpts: GenerateResponseOptions = {
          requiredCapability: capability === "chat" ? "text_chat" : capability,
          preferredModelId: modelToUse,
          onStreamText: streamGuard.wrappedCallback,
        };

        try {
          let replyText = "";
          if (isWorker) {
            const res = await executeManagedWorkerChat({
              cfg,
              modelId: modelToUse,
              messages,
              systemInstruction,
              signal,
              options: execOpts,
            });
            replyText = res.reply;
          } else if (cfg.protocol === "gemini_direct") {
            const res = await executeDirectGeminiChat({
              baseUrl: cfg.baseUrl,
              apiKey,
              modelId: modelToUse,
              messages,
              systemInstruction,
              thinkingLevel: capability === "reasoning" ? "HIGH" : "MEDIUM",
              signal,
              options: execOpts,
            });
            replyText = res.reply;
          } else if (cfg.protocol === "openrouter") {
            const res = await executeOpenRouterChat({
              baseUrl: cfg.baseUrl,
              apiKey,
              modelId: modelToUse,
              messages,
              systemInstruction,
              signal,
              options: execOpts,
            });
            replyText = res.reply;
          } else if (cfg.protocol === "anthropic_messages") {
            const res = await executeAnthropicMessages({
              baseUrl: cfg.baseUrl,
              apiKey,
              modelId: modelToUse,
              messages,
              systemInstruction,
              signal,
              options: execOpts,
            });
            replyText = res.reply;
          } else if (cfg.protocol === "cloudflare_workers_ai") {
            const res = await executeCloudflareWorkersChat({
              accountId: cfg.accountId,
              apiKey,
              modelId: modelToUse,
              messages,
              systemInstruction,
              signal,
              options: execOpts,
            });
            replyText = res.reply;
          } else {
            const res = await executeOpenAICompatibleChat({
              baseUrl: cfg.baseUrl,
              apiKey,
              providerName: "JARVIS",
              modelId: modelToUse,
              protocol: cfg.protocol,
              messages,
              systemInstruction,
              signal,
              options: execOpts,
            });
            replyText = res.reply;
          }

          const finalReply = enforceManagedOutputCharLimit(replyText);
          recordManagedSlotSuccess(cfg.providerId, slot.slotId);
          recordModelSuccess({
            uid: MANAGED_NAMESPACE_UID,
            instanceId: synthInst.instanceId,
            credentialFingerprint: credFp,
            modelId: modelToUse,
            latencyMs: Date.now() - startMs,
          });
          recordManagedRequestOutcome({
            uid,
            threadId,
            success: true,
            inputChars,
            outputChars: finalReply.length,
          });

          return {
            reply: finalReply,
            providerId: "jarvis_managed",
            modelId: "",
            providerLabel: "JARVIS",
            fallbackUsed: pIdx > 0 || mIdx > 0,
          };
        } catch (err) {
          if (
            (err instanceof DOMException || err instanceof Error) &&
            err.name === "AbortError"
          ) {
            throw err;
          }

          const classified = classifyRoutingFailure(err);

          // Non-duplication guard: NEVER retry or rotate after visible chunks already streamed
          if (streamGuard.hasEmittedAnyChunk()) {
            lastErrorWasPartialStream = true;
            recordManagedRequestOutcome({
              uid,
              threadId,
              success: false,
              inputChars,
              outputChars: 0,
            });
            throw new ProviderRequestError(
              "The response was interrupted before finishing. Partial output was kept to avoid duplicate text.",
              { errorType: "other", statusCode: classified.statusCode }
            );
          }

          recordModelFailure({
            uid: MANAGED_NAMESPACE_UID,
            instanceId: synthInst.instanceId,
            credentialFingerprint: credFp,
            modelId: modelToUse,
            category: classified.category,
            message: redactManagedSecrets(classified.message),
            retryAfterMs: classified.retryAfterMs,
          });

          // 404 recovery: refresh model catalog ONCE and pick another compatible model
          if (classified.category === "model_unavailable" && !refreshedOn404) {
            refreshedOn404 = true;
            try {
              const refreshed = await discoverManagedModels({
                cfg,
                apiKey,
                forceRefresh: true,
                signal,
              });
              const reranked = rankAndSelectModelsForRequest({
                uid: MANAGED_NAMESPACE_UID,
                instance: synthInst,
                credentialFingerprint: credFp,
                models: refreshed,
                capability: capability === "document_analysis" ? "document_analysis" : capability,
                requiredContextTokens,
                strictFreeOnly: false,
                excludedModelIds: attemptedModels,
                allowReasoningChatFallback: capability === "reasoning",
                allowDocumentChatFallback: capability === "document_analysis",
              });
              const nextIds = reranked.map((m) => m.id).slice(0, 5);
              if (nextIds.length > 0) {
                candidateModels.splice(mIdx + 1, candidateModels.length - (mIdx + 1), ...nextIds);
                continue;
              }
            } catch {
              // Proceed to next candidate model / slot
            }
          }

          if (
            (classified.category === "model_unavailable" ||
              classified.category === "server_error" ||
              classified.category === "timeout") &&
            mIdx + 1 < candidateModels.length
          ) {
            continue;
          }

          if (isWorker) {
            const isMaintenanceErr = Boolean(
              (err as { maintenance?: boolean } | null)?.maintenance
            );
            logManagedDiagnostic("chat", {
              category: isMaintenanceErr ? "maintenance" : classified.category,
              statusCode: classified.statusCode,
              reason: classified.message,
            });
            if (isMissingSessionError(err)) {
              lastWorkerAuthError = (err as Error).message;
              break;
            }
            if (isMaintenanceErr) {
              lastWorkerFailureDetail = redactManagedSecrets(classified.message);
              break;
            }
            if (
              classified.category === "invalid_credentials" ||
              classified.category === "forbidden"
            ) {
              // One user's Firebase 401/403 must never disable the shared Worker backend.
              lastWorkerAuthError = formatWorkerAuthError(classified);
              break;
            }
            lastWorkerFailureDetail = formatWorkerFailureDetail(classified, "chat");
            if (classified.category === "rate_limited") {
              recordManagedWorkerRateLimit(cfg.providerId, classified.retryAfterMs);
              break;
            }
            recordManagedProviderFailure(cfg.providerId, classified);
            break;
          }

          recordManagedSlotFailure(cfg.providerId, slot.slotId, classified);
          recordManagedProviderFailure(cfg.providerId, classified);

          if (
            classified.category === "invalid_credentials" ||
            classified.category === "forbidden" ||
            classified.category === "rate_limited"
          ) {
            break; // Rotate to next credential slot
          }
          break;
        }
      }
    }
  }

  if (!lastErrorWasPartialStream) {
    recordManagedRequestOutcome({
      uid,
      threadId,
      success: false,
      inputChars,
      outputChars: 0,
    });
  }

  if (lastWorkerAuthError) {
    throw new Error(redactManagedSecrets(lastWorkerAuthError));
  }

  if (lastWorkerFailureDetail) {
    throw new Error(redactManagedSecrets(lastWorkerFailureDetail));
  }

  throw new Error(
    "JARVIS AI is temporarily busy or unavailable across all managed routes. Please retry shortly or switch to Personal AI (BYOK) in Settings."
  );
}

/**
 * Executes a Managed AI image generation or editing request with anonymized identity.
 */
export async function executeManagedImageCapability(params: {
  uid: string;
  threadId?: string;
  prompt: string;
  aspectRatio?: ImageAspectRatio;
  mode?: "generate" | "edit";
  referenceImageBase64?: string;
  referenceImageMimeType?: string;
  signal?: AbortSignal;
}): Promise<{
  imageDataUrl: string;
  mimeType: string;
  caption: string;
  providerId: "jarvis_managed";
  modelId: "";
  fallbackUsed: boolean;
}> {
  const { uid, threadId, prompt, aspectRatio = "1:1", mode = "generate", signal } = params;
  const check = checkManagedRequestAllowed({ uid, threadId, inputChars: prompt.length });
  if (!check.allowed) {
    throw new Error(check.reason || "JARVIS AI request limit reached.");
  }

  const capKey: CentralCapabilityKey =
    mode === "edit" ? "image_editing" : "image_generation";
  const candidates = buildOrderedManagedCandidates(capKey);

  for (let pIdx = 0; pIdx < candidates.length; pIdx += 1) {
    const cfg = candidates[pIdx];
    const synthInst = toSyntheticInstance(cfg);
    const slots = getManagedSlotsOrdered(cfg);

    for (const { slot, apiKey } of slots) {
      const credFp = computeCredentialFingerprint(apiKey, cfg.baseUrl);
      let models: UniversalModelRecord[] = [];
      try {
        models = await discoverManagedModels({ cfg, apiKey, signal });
      } catch {
        continue;
      }
      const ranked = rankAndSelectModelsForRequest({
        uid: MANAGED_NAMESPACE_UID,
        instance: synthInst,
        credentialFingerprint: credFp,
        models,
        capability: capKey,
        strictFreeOnly: false,
      });
      const chosenModel = ranked[0]?.id;
      if (!chosenModel) continue;

      try {
        if (cfg.protocol === "gemini_direct") {
          const res = await executeDirectGeminiImageGeneration({
            baseUrl: cfg.baseUrl,
            apiKey,
            modelId: chosenModel,
            prompt,
            aspectRatio,
            referenceImageBase64: params.referenceImageBase64,
            referenceMimeType: params.referenceImageMimeType,
            signal,
          });
          if (res.dataUrl) {
            recordManagedSlotSuccess(cfg.providerId, slot.slotId);
            recordManagedRequestOutcome({
              uid,
              threadId,
              success: true,
              inputChars: prompt.length,
              outputChars: 0,
            });
            return {
              imageDataUrl: res.dataUrl,
              mimeType: res.mimeType,
              caption: "Generated by JARVIS.",
              providerId: "jarvis_managed",
              modelId: "",
              fallbackUsed: pIdx > 0,
            };
          }
        } else if (cfg.protocol === "openrouter") {
          const res = await generateOpenRouterImage({
            baseUrl: cfg.baseUrl,
            apiKey,
            modelId: chosenModel,
            prompt,
            aspectRatio,
            referenceImage:
              params.referenceImageBase64 && params.referenceImageMimeType
                ? {
                    base64Data: params.referenceImageBase64,
                    mimeType: params.referenceImageMimeType,
                  }
                : undefined,
            signal,
          });
          if (res.dataUrl) {
            recordManagedSlotSuccess(cfg.providerId, slot.slotId);
            recordManagedRequestOutcome({
              uid,
              threadId,
              success: true,
              inputChars: prompt.length,
              outputChars: 0,
            });
            return {
              imageDataUrl: res.dataUrl,
              mimeType: res.mimeType,
              caption: "Generated by JARVIS.",
              providerId: "jarvis_managed",
              modelId: "",
              fallbackUsed: pIdx > 0,
            };
          }
        } else if (cfg.protocol === "pollinations") {
          const res = await generatePollinationsImage({
            apiKey,
            prompt,
            aspectRatio,
            quality: "balanced",
            modelId: chosenModel,
            signal,
          });
          if (res.dataUrl) {
            recordManagedSlotSuccess(cfg.providerId, slot.slotId);
            recordManagedRequestOutcome({
              uid,
              threadId,
              success: true,
              inputChars: prompt.length,
              outputChars: 0,
            });
            return {
              imageDataUrl: res.dataUrl,
              mimeType: res.mimeType,
              caption: "Generated by JARVIS.",
              providerId: "jarvis_managed",
              modelId: "",
              fallbackUsed: pIdx > 0,
            };
          }
        } else if (cfg.protocol === "openai_chat" || cfg.protocol === "openai_responses") {
          const res = await executeOpenAICompatibleImageGen({
            baseUrl: cfg.baseUrl,
            apiKey,
            providerName: "JARVIS",
            modelId: chosenModel,
            prompt,
            aspectRatio,
            quality: "balanced",
            referenceImage:
              params.referenceImageBase64 && params.referenceImageMimeType
                ? {
                    base64Data: params.referenceImageBase64,
                    mimeType: params.referenceImageMimeType,
                  }
                : undefined,
            signal,
          });
          if (res.dataUrl) {
            recordManagedSlotSuccess(cfg.providerId, slot.slotId);
            recordManagedRequestOutcome({
              uid,
              threadId,
              success: true,
              inputChars: prompt.length,
              outputChars: 0,
            });
            return {
              imageDataUrl: res.dataUrl,
              mimeType: res.mimeType,
              caption: "Generated by JARVIS.",
              providerId: "jarvis_managed",
              modelId: "",
              fallbackUsed: pIdx > 0,
            };
          }
        }
      } catch (err) {
        if ((err instanceof DOMException || err instanceof Error) && err.name === "AbortError") {
          throw err;
        }
        const classified = classifyRoutingFailure(err);
        recordManagedSlotFailure(cfg.providerId, slot.slotId, classified);
        recordManagedProviderFailure(cfg.providerId, classified);
      }
    }
  }

  recordManagedRequestOutcome({
    uid,
    threadId,
    success: false,
    inputChars: prompt.length,
    outputChars: 0,
  });
  throw new Error(
    "JARVIS AI image generation is temporarily unavailable. Try again shortly or switch to Personal AI (BYOK)."
  );
}

/**
 * Inspects managed slot state for internal unit tests only (never expose to UI).
 */
export function getManagedSlotStatusForTests(
  providerId: BuiltInProviderId,
  slotId: string
): ManagedSlotHealthStatus | null {
  return slotHealthMap.get(slotKey(providerId, slotId))?.status || null;
}

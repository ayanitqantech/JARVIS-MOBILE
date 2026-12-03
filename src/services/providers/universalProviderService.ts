import {
  UNIVERSAL_PROVIDER_TEMPLATES,
  VERIFIED_FREE_IMAGE_DEFAULT,
} from "../../constants/jarvisDefaults";
import type {
  ApiProtocolId,
  BuiltInProviderId,
  CapabilityDefaultBinding,
  CapabilityDefaultsMap,
  CustomHttpProtocolConfig,
  ImageAspectRatio,
  ImageQualityTier,
  ProviderApiKeySlot,
  ProviderCreditsSummary,
  UniversalCapabilityKey,
  UniversalModelRecord,
  UniversalProviderInstance,
} from "../../types/jarvis";
import { validateBase64ImageIntegrity, extractDataUrlParts } from "../fileProcessor";
import {
  bootstrapDefaultCapabilities,
  getCapabilityDefaults,
  getImageFileSettings,
  getStoredUniversalProviders,
  getVoiceApiSettings,
  saveCapabilityDefaults,
  saveStoredUniversalProviders,
  saveVoiceApiSettings,
} from "../localAccountStore";
import {
  getQuotaSlotState,
  recordSlotFailure,
  recordSlotSuccess,
  resetSlotAttention,
} from "../quotaManager";
import {
  getLocalActiveProvider,
  getLocalApiKey,
  getLocalProviderPrefs,
  getScopedApiKey,
  getStorageMode,
  maskApiKey,
  readUniversalSlotKeyWithStatus,
  removeUniversalSlotKey,
  sanitizeSecretString,
  sanitizeSegment,
  setLocalActiveProvider,
  setUniversalSlotKey,
} from "../secureKeyStorage";
import {
  discoverAnthropicModels,
  executeAnthropicMessages,
} from "./adapters/anthropicAdapter";
import {
  createOpenAICompatibleEmbeddings,
  executeOpenAICompatibleChat,
  executeOpenAICompatibleImageGen,
  synthesizeOpenAICompatibleTts,
  transcribeOpenAICompatibleAudio,
} from "./adapters/openaiCompatibleAdapter";
import {
  executeOpenRouterChat,
  fetchOpenRouterCredits,
  generateOpenRouterImage,
} from "./adapters/openRouterAdapter";
import {
  executeCloudflareWorkersChat,
  executeCustomHttpRequest,
  generateHuggingFaceImage,
  generatePollinationsImage,
} from "./adapters/pollinationsHfCustomAdapter";
import { GeminiProvider } from "./geminiProvider";
import {
  ProviderRequestError,
  type GenerateResponseOptions,
  type ProviderChatMessage,
} from "./types";
import { smartProviderFetch, withTimeoutSignal } from "./universalHttp";
import {
  discoverInstanceModels,
  filterModelsByCapability,
  getMergedModelsForInstance,
  isFreeOpenRouterTextOnlyModel,
  selectDefaultModelForCapability,
} from "./universalModelRegistry";

const BUILTIN_DEFAULT_ORDER: BuiltInProviderId[] = [
  "cloudflare",
  "gemini",
  "openrouter",
  "openai",
  "groq",
  "anthropic",
  "deepseek",
  "mistral",
  "together",
  "fireworks",
  "huggingface",
  "pollinations",
];

const DEFAULT_CUSTOM_HTTP_CONFIG: CustomHttpProtocolConfig = {
  endpointUrl: "",
  method: "POST",
  authType: "bearer",
  authHeaderName: "Authorization",
  authQueryParam: "api_key",
  requestTemplateJson:
    '{\n  "model": "{{model}}",\n  "messages": [{ "role": "user", "content": "{{prompt}}" }]\n}',
  responseKind: "text_json",
  responseTextPath: "choices[0].message.content",
  responseImagePath: "data[0].b64_json",
  modelsEndpointUrl: "",
};

const PRIVATE_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
  /^\[?fc[0-9a-f]{2}:/i,
  /^\[?fd[0-9a-f]{2}:/i,
  /^\[?fe80:/i,
];

export function assertSafeUniversalBaseUrl(
  rawUrl: string,
  allowServerRelative = false
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (allowServerRelative && trimmed === "/api/gemini") {
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid HTTPS URL (e.g. https://api.example.com/v1).");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Provider endpoints must use HTTPS.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials must not be embedded inside URLs.");
  }
  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOST_PATTERNS.some((re) => re.test(host))) {
    throw new Error("Localhost and private network URLs are blocked for security.");
  }
  return parsed.toString().replace(/\/+$/, "");
}

function buildQuotaIdForUniversalSlot(instanceId: string, slotId: string): string {
  return `uprov:${instanceId}:${slotId}`;
}

function makeDefaultInstanceFromTemplate(
  providerType: BuiltInProviderId,
  overrides?: Partial<UniversalProviderInstance>
): UniversalProviderInstance {
  const tpl = UNIVERSAL_PROVIDER_TEMPLATES[providerType];
  const now = Date.now();
  const instanceId = overrides?.instanceId || providerType;
  return {
    instanceId,
    providerType,
    displayName: overrides?.displayName || tpl.displayName,
    enabled: overrides?.enabled ?? true,
    protocol: overrides?.protocol || tpl.defaultProtocol,
    baseUrl:
      overrides?.baseUrl !== undefined ? overrides.baseUrl : tpl.defaultBaseUrl,
    accountId: overrides?.accountId,
    requiresApiKey: tpl.requiresApiKey,
    serverManaged: tpl.serverManaged,
    capabilities: { ...tpl.capabilities },
    keySlots: overrides?.keySlots || [
      {
        slotId: "primary",
        label: "Primary Key",
        enabled: true,
        priority: 1,
        hasKey: Boolean(tpl.serverManaged),
        maskedKey: tpl.serverManaged ? "Server-Managed" : "",
        storageMode: tpl.serverManaged ? "server_managed" : getStorageMode(),
        lastStatus: tpl.serverManaged ? "connected" : "untested",
      },
    ],
    activeSlotId: overrides?.activeSlotId || "primary",
    discoveredModels: overrides?.discoveredModels || [],
    lastModelRefreshMs: overrides?.lastModelRefreshMs ?? null,
    creditsSummary: overrides?.creditsSummary,
    connectionStatus:
      overrides?.connectionStatus ||
      (tpl.serverManaged
        ? "server_ready"
        : tpl.requiresApiKey
          ? "missing_key"
          : "configured"),
    lastStatusMessage:
      overrides?.lastStatusMessage ||
      (tpl.serverManaged
        ? "Server-managed endpoint ready."
        : tpl.requiresApiKey
          ? `Add a ${tpl.displayName} API key in a key slot.`
          : "Ready via server proxy or optional BYOK credentials."),
    customHttp:
      providerType === "custom_http"
        ? overrides?.customHttp || { ...DEFAULT_CUSTOM_HTTP_CONFIG }
        : overrides?.customHttp,
    builtIn: overrides?.builtIn ?? true,
    createdAtMs: overrides?.createdAtMs ?? now,
    updatedAtMs: overrides?.updatedAtMs ?? now,
  };
}

export async function ensureUniversalProvidersInitialized(
  uid: string
): Promise<UniversalProviderInstance[]> {
  bootstrapDefaultCapabilities(uid);
  const existing = getStoredUniversalProviders(uid);

  const byId = new Map<string, UniversalProviderInstance>();
  for (const inst of existing) {
    byId.set(inst.instanceId, inst);
  }

  let changed = existing.length === 0;
  for (const providerType of BUILTIN_DEFAULT_ORDER) {
    if (!byId.has(providerType)) {
      byId.set(providerType, makeDefaultInstanceFromTemplate(providerType));
      changed = true;
    }
  }

  // Migrate legacy keys / custom endpoints / Cloudflare account ID cleanly into built-in instances
  const storageMode = getStorageMode();
  const groqInst = byId.get("groq");
  if (groqInst) {
    const legacyGroq = (await getLocalApiKey(uid, "groq")).trim();
    const legacyPrefs = getLocalProviderPrefs(uid, "groq");
    const primarySlot = groqInst.keySlots.find((s) => s.slotId === "primary");
    if (legacyGroq && primarySlot && !primarySlot.hasKey) {
      primarySlot.hasKey = true;
      primarySlot.maskedKey = maskApiKey(legacyGroq);
      primarySlot.storageMode = storageMode;
      groqInst.connectionStatus = "configured";
      groqInst.lastStatusMessage = "Migrated from saved Groq API key.";
      changed = true;
    }
    if (
      legacyPrefs.customEndpoint &&
      groqInst.baseUrl === UNIVERSAL_PROVIDER_TEMPLATES.groq.defaultBaseUrl
    ) {
      groqInst.baseUrl = legacyPrefs.customEndpoint;
      changed = true;
    }
  }

  const openaiInst = byId.get("openai");
  if (openaiInst) {
    const legacyOpenai = (await getLocalApiKey(uid, "openai")).trim();
    const legacyPrefs = getLocalProviderPrefs(uid, "openai");
    const primarySlot = openaiInst.keySlots.find((s) => s.slotId === "primary");
    if (legacyOpenai && primarySlot && !primarySlot.hasKey) {
      primarySlot.hasKey = true;
      primarySlot.maskedKey = maskApiKey(legacyOpenai);
      primarySlot.storageMode = storageMode;
      openaiInst.connectionStatus = "configured";
      openaiInst.lastStatusMessage = "Migrated from saved OpenAI API key.";
      changed = true;
    }
    if (
      legacyPrefs.customEndpoint &&
      openaiInst.baseUrl === UNIVERSAL_PROVIDER_TEMPLATES.openai.defaultBaseUrl
    ) {
      openaiInst.baseUrl = legacyPrefs.customEndpoint;
      changed = true;
    }
  }

  const cfInst = byId.get("cloudflare");
  if (cfInst) {
    const imgPrefs = getImageFileSettings(uid);
    const cfToken = (await getScopedApiKey(uid, "cloudflare_api_token")).trim();
    const primarySlot = cfInst.keySlots.find((s) => s.slotId === "primary");
    if (imgPrefs.cloudflareAccountId && !cfInst.accountId) {
      cfInst.accountId = imgPrefs.cloudflareAccountId;
      changed = true;
    }
    if (cfToken && primarySlot && !primarySlot.hasKey) {
      primarySlot.hasKey = true;
      primarySlot.maskedKey = maskApiKey(cfToken);
      primarySlot.storageMode = storageMode;
      cfInst.connectionStatus = "configured";
      cfInst.lastStatusMessage = "Cloudflare Workers AI BYOK token configured.";
      changed = true;
    }
  }

  // Sync legacy activeProvider if user hasn't explicitly bound universal chat capability differently
  const legacyActive = getLocalActiveProvider(uid);
  const capDefaults = getCapabilityDefaults(uid);
  if (
    legacyActive &&
    (legacyActive === "groq" || legacyActive === "openai" || legacyActive === "gemini") &&
    capDefaults.chat.providerInstanceId === "gemini" &&
    legacyActive !== "gemini"
  ) {
    const targetInst = byId.get(legacyActive);
    const defaultModel = targetInst
      ? selectDefaultModelForCapability(
          getMergedModelsForInstance(uid, targetInst),
          "chat"
        )?.id || capDefaults.chat.modelId
      : capDefaults.chat.modelId;
    saveCapabilityDefaults(uid, {
      chat: {
        providerInstanceId: legacyActive,
        modelId: defaultModel,
        protocol: targetInst?.protocol,
        allowFallback: capDefaults.chat.allowFallback,
      },
    });
  }

  const list = Array.from(byId.values());
  if (changed) {
    return saveStoredUniversalProviders(uid, list);
  }
  return list;
}

export function getUniversalProvidersSnapshotSync(
  uid: string
): UniversalProviderInstance[] {
  bootstrapDefaultCapabilities(uid);
  const existing = getStoredUniversalProviders(uid);
  if (existing.length > 0) return existing;
  return BUILTIN_DEFAULT_ORDER.map((id) => makeDefaultInstanceFromTemplate(id));
}

export async function getUniversalProviderById(
  uid: string,
  instanceId: string
): Promise<UniversalProviderInstance | undefined> {
  const list = await ensureUniversalProvidersInitialized(uid);
  return list.find((p) => p.instanceId === instanceId);
}

export function syncLegacyActiveProviderToUniversal(
  uid: string,
  providerId: "groq" | "openai" | "gemini"
): void {
  const capDefaults = getCapabilityDefaults(uid);
  if (capDefaults.chat.providerInstanceId === providerId) return;
  const list = getUniversalProvidersSnapshotSync(uid);
  const inst = list.find((p) => p.instanceId === providerId);
  const models = inst ? getMergedModelsForInstance(uid, inst) : [];
  const nextModel =
    selectDefaultModelForCapability(models, "chat")?.id ||
    UNIVERSAL_PROVIDER_TEMPLATES[providerId]?.curatedModels[0]?.id ||
    "";
  saveCapabilityDefaults(uid, {
    chat: {
      providerInstanceId: providerId,
      modelId: nextModel,
      protocol: inst?.protocol || UNIVERSAL_PROVIDER_TEMPLATES[providerId].defaultProtocol,
      allowFallback: capDefaults.chat.allowFallback,
    },
  });
}

export async function setCapabilityDefaultBinding(
  uid: string,
  capability: UniversalCapabilityKey,
  binding: CapabilityDefaultBinding
): Promise<CapabilityDefaultsMap> {
  const list = await ensureUniversalProvidersInitialized(uid);
  const inst = list.find((p) => p.instanceId === binding.providerInstanceId);

  if (capability === "image_generation" && inst) {
    if (
      inst.providerType === "openrouter" &&
      isFreeOpenRouterTextOnlyModel(binding.modelId)
    ) {
      throw new Error(
        `"${binding.modelId}" is a text-only free model on OpenRouter and cannot be set as the Image Generation default.`
      );
    }
  }

  const normalizedBinding: CapabilityDefaultBinding = {
    ...binding,
    protocol: binding.protocol || inst?.protocol,
  };

  const updated = saveCapabilityDefaults(uid, {
    [capability]: normalizedBinding,
  });

  if (
    capability === "chat" &&
    (binding.providerInstanceId === "groq" ||
      binding.providerInstanceId === "openai" ||
      binding.providerInstanceId === "gemini")
  ) {
    setLocalActiveProvider(uid, binding.providerInstanceId);
  }

  if (capability === "tts") {
    const currentVoice = getVoiceApiSettings(uid);
    if (binding.providerInstanceId === "device") {
      saveVoiceApiSettings(uid, {
        providerId: "device",
        voiceOptionId: binding.modelId || currentVoice.voiceOptionId,
      });
    } else if (binding.providerInstanceId === "gemini") {
      saveVoiceApiSettings(uid, {
        providerId: "gemini",
        voiceOptionId: binding.modelId || "Kore",
      });
    } else if (binding.providerInstanceId === "openai") {
      saveVoiceApiSettings(uid, {
        providerId: "openai",
        voiceOptionId: currentVoice.voiceOptionId || "alloy",
      });
    }
  }

  return updated;
}

export async function createUniversalProviderInstance(
  uid: string,
  params: {
    providerType: BuiltInProviderId;
    displayName: string;
    baseUrl?: string;
    protocol?: ApiProtocolId;
    accountId?: string;
    initialApiKey?: string;
    customHttp?: CustomHttpProtocolConfig;
  }
): Promise<UniversalProviderInstance> {
  const list = await ensureUniversalProvidersInitialized(uid);
  const tpl = UNIVERSAL_PROVIDER_TEMPLATES[params.providerType];
  const baseSlug = sanitizeSegment(params.providerType);
  const suffix = Math.random().toString(36).slice(2, 6);
  const instanceId = `${baseSlug}_${suffix}`;

  const rawUrl = params.baseUrl !== undefined ? params.baseUrl : tpl.defaultBaseUrl;
  const validatedUrl =
    params.providerType === "custom_http"
      ? ""
      : assertSafeUniversalBaseUrl(rawUrl, params.providerType === "gemini");

  let normalizedCustomHttp = params.customHttp;
  if (params.providerType === "custom_http") {
    const endpoint = assertSafeUniversalBaseUrl(
      params.customHttp?.endpointUrl || rawUrl || ""
    );
    if (!endpoint) {
      throw new Error("A valid HTTPS endpoint URL is required for Custom HTTP providers.");
    }
    normalizedCustomHttp = {
      ...DEFAULT_CUSTOM_HTTP_CONFIG,
      ...(params.customHttp || {}),
      endpointUrl: endpoint,
      modelsEndpointUrl: params.customHttp?.modelsEndpointUrl
        ? assertSafeUniversalBaseUrl(params.customHttp.modelsEndpointUrl)
        : "",
    };
  }

  const trimmedKey = (params.initialApiKey || "").trim();
  if (trimmedKey) {
    await setUniversalSlotKey(uid, instanceId, "primary", trimmedKey);
  }

  const created = makeDefaultInstanceFromTemplate(params.providerType, {
    instanceId,
    displayName: params.displayName.trim() || tpl.displayName,
    baseUrl:
      params.providerType === "custom_http"
        ? normalizedCustomHttp?.endpointUrl || ""
        : validatedUrl,
    protocol: params.protocol || tpl.defaultProtocol,
    accountId: params.accountId?.trim() || undefined,
    customHttp: normalizedCustomHttp,
    builtIn: false,
    connectionStatus: trimmedKey
      ? "configured"
      : tpl.serverManaged
        ? "server_ready"
        : tpl.requiresApiKey
          ? "missing_key"
          : "configured",
    lastStatusMessage: trimmedKey
      ? "API key saved encrypted on device."
      : "Provider endpoint added.",
    keySlots: [
      {
        slotId: "primary",
        label: "Primary Key",
        enabled: true,
        priority: 1,
        hasKey: Boolean(trimmedKey) || Boolean(tpl.serverManaged),
        maskedKey: trimmedKey
          ? maskApiKey(trimmedKey)
          : tpl.serverManaged
            ? "Server-Managed"
            : "",
        storageMode: tpl.serverManaged ? "server_managed" : getStorageMode(),
        lastStatus: trimmedKey ? "untested" : "untested",
      },
    ],
  });

  saveStoredUniversalProviders(uid, [...list, created]);
  return created;
}

export async function updateUniversalProviderInstance(
  uid: string,
  instanceId: string,
  patch: Partial<
    Pick<
      UniversalProviderInstance,
      "displayName" | "enabled" | "protocol" | "baseUrl" | "accountId" | "customHttp" | "capabilities"
    >
  >
): Promise<UniversalProviderInstance> {
  const list = await ensureUniversalProvidersInitialized(uid);
  const idx = list.findIndex((p) => p.instanceId === instanceId);
  if (idx === -1) {
    throw new Error(`Provider instance "${instanceId}" not found.`);
  }
  const current = list[idx];
  const nextBaseUrl =
    patch.baseUrl !== undefined
      ? assertSafeUniversalBaseUrl(patch.baseUrl, current.providerType === "gemini")
      : current.baseUrl;

  let nextCustomHttp = current.customHttp;
  if (patch.customHttp) {
    const endpoint = assertSafeUniversalBaseUrl(
      patch.customHttp.endpointUrl || nextBaseUrl || ""
    );
    nextCustomHttp = {
      ...DEFAULT_CUSTOM_HTTP_CONFIG,
      ...(current.customHttp || {}),
      ...patch.customHttp,
      endpointUrl: endpoint,
      modelsEndpointUrl: patch.customHttp.modelsEndpointUrl
        ? assertSafeUniversalBaseUrl(patch.customHttp.modelsEndpointUrl)
        : "",
    };
  }

  const updated: UniversalProviderInstance = {
    ...current,
    ...patch,
    displayName: patch.displayName?.trim() || current.displayName,
    baseUrl: nextBaseUrl,
    accountId:
      patch.accountId !== undefined
        ? patch.accountId.trim() || undefined
        : current.accountId,
    customHttp: nextCustomHttp,
    updatedAtMs: Date.now(),
  };
  list[idx] = updated;
  saveStoredUniversalProviders(uid, list);
  return updated;
}

export async function deleteUniversalProviderInstance(
  uid: string,
  instanceId: string
): Promise<UniversalProviderInstance[]> {
  const list = await ensureUniversalProvidersInitialized(uid);
  const target = list.find((p) => p.instanceId === instanceId);
  if (!target) return list;
  if (target.builtIn) {
    throw new Error("Built-in providers cannot be deleted; disable them instead.");
  }

  for (const slot of target.keySlots || []) {
    await removeUniversalSlotKey(uid, instanceId, slot.slotId);
    resetSlotAttention(uid, buildQuotaIdForUniversalSlot(instanceId, slot.slotId));
  }

  const next = list.filter((p) => p.instanceId !== instanceId);
  saveStoredUniversalProviders(uid, next);

  // Reset any capability defaults pointing at the removed instance safely
  const caps = getCapabilityDefaults(uid);
  const patch: Partial<CapabilityDefaultsMap> = {};
  if (caps.image_generation.providerInstanceId === instanceId) {
    patch.image_generation = {
      providerInstanceId: VERIFIED_FREE_IMAGE_DEFAULT.instanceId,
      modelId: VERIFIED_FREE_IMAGE_DEFAULT.modelId,
      protocol: "cloudflare_workers_ai",
      allowFallback: false,
      strictFreeOnly: true,
    };
  }
  (["chat", "reasoning", "vision", "tts", "stt", "video", "embeddings"] as const).forEach(
    (cap) => {
      if (caps[cap].providerInstanceId === instanceId) {
        patch[cap] = {
          providerInstanceId: "gemini",
          modelId: "",
          allowFallback: true,
        };
      }
    }
  );
  if (Object.keys(patch).length > 0) {
    saveCapabilityDefaults(uid, patch);
  }

  return next;
}

export async function saveProviderKeySlot(
  uid: string,
  instanceId: string,
  params: {
    slotId?: string;
    label: string;
    apiKey?: string;
    enabled?: boolean;
    priority?: number;
    makePrimary?: boolean;
  }
): Promise<UniversalProviderInstance> {
  const list = await ensureUniversalProvidersInitialized(uid);
  const idx = list.findIndex((p) => p.instanceId === instanceId);
  if (idx === -1) {
    throw new Error(`Provider "${instanceId}" not found.`);
  }
  const inst = { ...list[idx], keySlots: [...(list[idx].keySlots || [])] };
  const slotId = sanitizeSegment(
    params.slotId || `slot_${Math.random().toString(36).slice(2, 6)}`
  );
  const trimmedKey = params.apiKey?.trim();
  if (trimmedKey) {
    await setUniversalSlotKey(uid, instanceId, slotId, trimmedKey);
    resetSlotAttention(uid, buildQuotaIdForUniversalSlot(instanceId, slotId));
  }

  const existingSlotIdx = inst.keySlots.findIndex((s) => s.slotId === slotId);
  const storageMode = inst.serverManaged ? "server_managed" : getStorageMode();
  const prevSlot = existingSlotIdx >= 0 ? inst.keySlots[existingSlotIdx] : undefined;
  const nextSlot: ProviderApiKeySlot = {
    slotId,
    label: params.label.trim() || prevSlot?.label || `Key ${inst.keySlots.length + 1}`,
    enabled: params.enabled ?? prevSlot?.enabled ?? true,
    priority: params.priority ?? prevSlot?.priority ?? inst.keySlots.length + 1,
    hasKey: Boolean(trimmedKey) || Boolean(prevSlot?.hasKey) || Boolean(inst.serverManaged),
    maskedKey: trimmedKey
      ? maskApiKey(trimmedKey)
      : prevSlot?.maskedKey || "",
    storageMode,
    lastStatus: trimmedKey ? "untested" : prevSlot?.lastStatus || "untested",
    lastErrorMessage: trimmedKey ? undefined : prevSlot?.lastErrorMessage,
    cooldownUntilMs: trimmedKey ? null : prevSlot?.cooldownUntilMs ?? null,
  };

  if (existingSlotIdx >= 0) {
    inst.keySlots[existingSlotIdx] = nextSlot;
  } else {
    inst.keySlots.push(nextSlot);
  }

  if (params.makePrimary || !inst.activeSlotId) {
    inst.activeSlotId = slotId;
  }
  const anyKey = inst.keySlots.some((s) => s.enabled && s.hasKey);
  if (anyKey && inst.connectionStatus === "missing_key") {
    inst.connectionStatus = "configured";
    inst.lastStatusMessage = "API key saved encrypted on device.";
  }
  inst.updatedAtMs = Date.now();
  list[idx] = inst;
  saveStoredUniversalProviders(uid, list);
  return inst;
}

export async function removeProviderKeySlot(
  uid: string,
  instanceId: string,
  slotId: string
): Promise<UniversalProviderInstance> {
  const list = await ensureUniversalProvidersInitialized(uid);
  const idx = list.findIndex((p) => p.instanceId === instanceId);
  if (idx === -1) throw new Error(`Provider "${instanceId}" not found.`);
  const inst = { ...list[idx], keySlots: [...(list[idx].keySlots || [])] };

  await removeUniversalSlotKey(uid, instanceId, slotId);
  resetSlotAttention(uid, buildQuotaIdForUniversalSlot(instanceId, slotId));

  if (inst.keySlots.length <= 1) {
    inst.keySlots = [
      {
        slotId: "primary",
        label: "Primary Key",
        enabled: true,
        priority: 1,
        hasKey: Boolean(inst.serverManaged),
        maskedKey: "",
        storageMode: inst.serverManaged ? "server_managed" : getStorageMode(),
        lastStatus: "untested",
      },
    ];
    inst.activeSlotId = "primary";
  } else {
    inst.keySlots = inst.keySlots.filter((s) => s.slotId !== slotId);
    if (inst.activeSlotId === slotId) {
      inst.activeSlotId = inst.keySlots[0].slotId;
    }
  }

  const anyKey = inst.keySlots.some((s) => s.enabled && s.hasKey);
  if (!anyKey && inst.requiresApiKey) {
    inst.connectionStatus = "missing_key";
    inst.lastStatusMessage = `Add a ${inst.displayName} API key.`;
  }
  inst.updatedAtMs = Date.now();
  list[idx] = inst;
  saveStoredUniversalProviders(uid, list);
  return inst;
}

async function resolveOrderedExecutionSlots(
  uid: string,
  instance: UniversalProviderInstance
): Promise<Array<{ slot: ProviderApiKeySlot; apiKey: string; quotaId: string }>> {
  const enabledSlots = [...(instance.keySlots || [])].filter((s) => s.enabled);
  enabledSlots.sort((a, b) => {
    if (a.slotId === instance.activeSlotId && b.slotId !== instance.activeSlotId) {
      return -1;
    }
    if (b.slotId === instance.activeSlotId && a.slotId !== instance.activeSlotId) {
      return 1;
    }
    return (a.priority || 99) - (b.priority || 99);
  });

  if (enabledSlots.length === 0) {
    enabledSlots.push({
      slotId: "primary",
      label: "Primary Key",
      enabled: true,
      priority: 1,
      hasKey: Boolean(instance.serverManaged),
      maskedKey: "",
      storageMode: instance.serverManaged ? "server_managed" : getStorageMode(),
    });
  }

  const resolved: Array<{
    slot: ProviderApiKeySlot;
    apiKey: string;
    quotaId: string;
  }> = [];
  for (const slot of enabledSlots) {
    const quotaId = buildQuotaIdForUniversalSlot(instance.instanceId, slot.slotId);
    const read = await readUniversalSlotKeyWithStatus(
      uid,
      instance.instanceId,
      slot.slotId
    );
    const apiKey = read.value.trim();
    if (instance.requiresApiKey && !apiKey) continue;

    const q = getQuotaSlotState(uid, quotaId, {
      hasApiKey: !instance.requiresApiKey || Boolean(apiKey),
      enabled: slot.enabled,
    });
    if (q.availability === "cooldown" || q.availability === "auth_required") {
      continue;
    }
    resolved.push({ slot, apiKey, quotaId });
  }
  return resolved;
}

function updateSlotOutcomeOnInstance(
  uid: string,
  instanceId: string,
  slotId: string,
  patch: Partial<ProviderApiKeySlot> & {
    connectionStatus?: UniversalProviderInstance["connectionStatus"];
    lastStatusMessage?: string;
    creditsSummary?: ProviderCreditsSummary;
    discoveredModels?: UniversalModelRecord[];
  }
): void {
  const list = getStoredUniversalProviders(uid);
  const idx = list.findIndex((p) => p.instanceId === instanceId);
  if (idx === -1) return;
  const inst = { ...list[idx] };
  inst.keySlots = (inst.keySlots || []).map((s) =>
    s.slotId === slotId
      ? {
          ...s,
          lastStatus: patch.lastStatus ?? s.lastStatus,
          lastErrorMessage:
            patch.lastErrorMessage !== undefined
              ? patch.lastErrorMessage
              : s.lastErrorMessage,
          lastTestedAtMs: patch.lastTestedAtMs ?? s.lastTestedAtMs,
          cooldownUntilMs:
            patch.cooldownUntilMs !== undefined
              ? patch.cooldownUntilMs
              : s.cooldownUntilMs,
        }
      : s
  );
  if (patch.connectionStatus) inst.connectionStatus = patch.connectionStatus;
  if (patch.lastStatusMessage) {
    inst.lastStatusMessage = sanitizeSecretString(patch.lastStatusMessage);
  }
  if (patch.creditsSummary) inst.creditsSummary = patch.creditsSummary;
  if (patch.discoveredModels) {
    inst.discoveredModels = patch.discoveredModels;
    inst.lastModelRefreshMs = Date.now();
  }
  inst.updatedAtMs = Date.now();
  list[idx] = inst;
  saveStoredUniversalProviders(uid, list);
}

export async function refreshInstanceModelsAndCredits(
  uid: string,
  instanceId: string,
  options?: { forceRefresh?: boolean; slotId?: string; signal?: AbortSignal }
): Promise<{
  models: UniversalModelRecord[];
  creditsSummary?: ProviderCreditsSummary;
}> {
  const list = await ensureUniversalProvidersInitialized(uid);
  const inst = list.find((p) => p.instanceId === instanceId);
  if (!inst) throw new Error(`Provider "${instanceId}" not found.`);

  const targetSlotId = options?.slotId || inst.activeSlotId || "primary";
  const key = inst.serverManaged
    ? ""
    : (await readUniversalSlotKeyWithStatus(uid, instanceId, targetSlotId)).value.trim();

  const models = await discoverInstanceModels({
    uid,
    instance: inst,
    apiKey: key,
    forceRefresh: options?.forceRefresh,
    signal: options?.signal,
  });

  let creditsSummary: ProviderCreditsSummary | undefined = inst.creditsSummary;
  if (inst.providerType === "openrouter" && key) {
    const credits = await fetchOpenRouterCredits({
      baseUrl: inst.baseUrl,
      apiKey: key,
      signal: options?.signal,
    }).catch(() => null);
    if (credits) creditsSummary = credits;
  }

  updateSlotOutcomeOnInstance(uid, instanceId, targetSlotId, {
    discoveredModels: models,
    creditsSummary,
  });

  return { models, creditsSummary };
}

export async function testUniversalProviderInstance(
  uid: string,
  instanceId: string,
  options?: { slotId?: string; signal?: AbortSignal }
): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
  modelsCount: number;
  creditsSummary?: ProviderCreditsSummary;
}> {
  const start = Date.now();
  const list = await ensureUniversalProvidersInitialized(uid);
  const inst = list.find((p) => p.instanceId === instanceId);
  if (!inst) {
    return {
      ok: false,
      latencyMs: 0,
      message: `Provider "${instanceId}" not found.`,
      modelsCount: 0,
    };
  }

  const slotId = options?.slotId || inst.activeSlotId || "primary";
  const quotaId = buildQuotaIdForUniversalSlot(instanceId, slotId);
  const key = inst.serverManaged
    ? ""
    : (await readUniversalSlotKeyWithStatus(uid, instanceId, slotId)).value.trim();

  if (inst.requiresApiKey && !key) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: `${inst.displayName} API key is missing in slot "${slotId}".`,
      modelsCount: 0,
    };
  }

  try {
    if (inst.protocol === "gemini_server") {
      const gp = new GeminiProvider();
      const testRes = await gp.testConnection(
        { providerId: "gemini", apiKey: "", cacheScope: uid },
        options?.signal
      );
      const models = testRes.ok
        ? await discoverInstanceModels({
            uid,
            instance: inst,
            forceRefresh: true,
            signal: options?.signal,
          }).catch(() => getMergedModelsForInstance(uid, inst))
        : [];
      if (testRes.ok) {
        resetSlotAttention(uid, quotaId);
        recordSlotSuccess(uid, quotaId);
        updateSlotOutcomeOnInstance(uid, instanceId, slotId, {
          lastStatus: "connected",
          lastTestedAtMs: Date.now(),
          connectionStatus: "connected",
          lastStatusMessage: testRes.message,
          discoveredModels: models,
        });
      } else {
        updateSlotOutcomeOnInstance(uid, instanceId, slotId, {
          lastStatus: "error",
          lastErrorMessage: testRes.message,
          lastTestedAtMs: Date.now(),
          connectionStatus: "error",
          lastStatusMessage: testRes.message,
        });
      }
      return {
        ok: testRes.ok,
        latencyMs: Date.now() - start,
        message: testRes.message,
        modelsCount: models.length,
      };
    }

    if (inst.protocol === "cloudflare_workers_ai") {
      const models = await discoverInstanceModels({
        uid,
        instance: inst,
        apiKey: key,
        forceRefresh: true,
        signal: options?.signal,
      });
      if (inst.accountId?.trim() && key) {
        const cfVerify = await smartProviderFetch({
          url: "https://api.cloudflare.com/client/v4/user/tokens/verify",
          method: "GET",
          headers: { Authorization: `Bearer ${key}` },
          useProxy: true,
          signal: options?.signal,
        });
        if (!cfVerify.ok) {
          throw new ProviderRequestError(
            `Cloudflare token verification failed (HTTP ${cfVerify.status}).`,
            { errorType: "auth", statusCode: cfVerify.status }
          );
        }
      }
      recordSlotSuccess(uid, quotaId);
      const msg = key
        ? `Cloudflare Workers AI BYOK verified · ${models.length} models ready.`
        : `Cloudflare Workers AI server-proxy default ready · ${models.length} models.`;
      updateSlotOutcomeOnInstance(uid, instanceId, slotId, {
        lastStatus: "connected",
        lastTestedAtMs: Date.now(),
        connectionStatus: "connected",
        lastStatusMessage: msg,
        discoveredModels: models,
      });
      return {
        ok: true,
        latencyMs: Date.now() - start,
        message: msg,
        modelsCount: models.length,
      };
    }

    if (inst.providerType === "huggingface") {
      const { signal: whoSig, cleanup } = withTimeoutSignal(options?.signal, 15_000);
      try {
        const whoRes = await smartProviderFetch({
          url: "https://huggingface.co/api/whoami-v2",
          method: "GET",
          headers: { Authorization: `Bearer ${key}` },
          useProxy: true,
          signal: whoSig,
        });
        if (!whoRes.ok) {
          throw new ProviderRequestError(
            `Hugging Face token check failed (HTTP ${whoRes.status}).`,
            { errorType: whoRes.status === 401 ? "auth" : "other", statusCode: whoRes.status }
          );
        }
      } finally {
        cleanup();
      }
    }

    if (inst.protocol === "anthropic_messages") {
      const models = await discoverAnthropicModels({
        baseUrl: inst.baseUrl,
        apiKey: key,
        providerInstanceId: inst.instanceId,
        signal: options?.signal,
      });
      recordSlotSuccess(uid, quotaId);
      const msg = `Connected to Anthropic · ${models.length} models discovered.`;
      updateSlotOutcomeOnInstance(uid, instanceId, slotId, {
        lastStatus: "connected",
        lastTestedAtMs: Date.now(),
        connectionStatus: "connected",
        lastStatusMessage: msg,
        discoveredModels: models,
      });
      return {
        ok: true,
        latencyMs: Date.now() - start,
        message: msg,
        modelsCount: models.length,
      };
    }

    if (inst.protocol === "custom_http") {
      const endpoint = assertSafeUniversalBaseUrl(
        inst.customHttp?.modelsEndpointUrl || inst.customHttp?.endpointUrl || inst.baseUrl
      );
      if (!endpoint) {
        throw new Error("Custom HTTP endpoint URL is required.");
      }
      const models = await discoverInstanceModels({
        uid,
        instance: inst,
        apiKey: key,
        forceRefresh: true,
        signal: options?.signal,
      });
      recordSlotSuccess(uid, quotaId);
      const msg = `Custom HTTPS endpoint validated (${new URL(endpoint).hostname}).`;
      updateSlotOutcomeOnInstance(uid, instanceId, slotId, {
        lastStatus: "connected",
        lastTestedAtMs: Date.now(),
        connectionStatus: "connected",
        lastStatusMessage: msg,
        discoveredModels: models,
      });
      return {
        ok: true,
        latencyMs: Date.now() - start,
        message: msg,
        modelsCount: models.length,
      };
    }

    const { models, creditsSummary } = await refreshInstanceModelsAndCredits(
      uid,
      instanceId,
      { forceRefresh: true, slotId, signal: options?.signal }
    );
    resetSlotAttention(uid, quotaId);
    recordSlotSuccess(uid, quotaId);
    const creditNote = creditsSummary?.label ? ` · ${creditsSummary.label}` : "";
    const msg = `Connected to ${inst.displayName} · ${models.length} models ready${creditNote}.`;
    updateSlotOutcomeOnInstance(uid, instanceId, slotId, {
      lastStatus: "connected",
      lastTestedAtMs: Date.now(),
      connectionStatus: "connected",
      lastStatusMessage: msg,
      creditsSummary,
      discoveredModels: models,
    });
    return {
      ok: true,
      latencyMs: Date.now() - start,
      message: msg,
      modelsCount: models.length,
      creditsSummary,
    };
  } catch (err) {
    const cleanMsg = sanitizeSecretString(
      err instanceof Error ? err.message : `${inst.displayName} connection test failed.`
    );
    const isAuth =
      (err instanceof ProviderRequestError && err.errorType === "auth") ||
      /401|403|unauthorized|invalid.*key/i.test(cleanMsg);
    const isQuota =
      (err instanceof ProviderRequestError && err.errorType === "quota") ||
      /429|402|quota|rate limit/i.test(cleanMsg);

    recordSlotFailure(uid, quotaId, {
      errorType: isAuth ? "auth" : isQuota ? "quota" : "other",
      message: cleanMsg,
    });
    updateSlotOutcomeOnInstance(uid, instanceId, slotId, {
      lastStatus: isAuth ? "auth_error" : isQuota ? "quota_exhausted" : "error",
      lastErrorMessage: cleanMsg,
      lastTestedAtMs: Date.now(),
      connectionStatus: "error",
      lastStatusMessage: cleanMsg,
    });
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: cleanMsg,
      modelsCount: 0,
    };
  }
}

export async function executeUniversalTextCapability(params: {
  uid: string;
  capability: "chat" | "reasoning" | "vision" | "document_analysis" | "video";
  messages: ProviderChatMessage[];
  systemInstruction: string;
  overrideInstanceId?: string;
  overrideModelId?: string;
  thinkingLevel?: "LOW" | "MEDIUM" | "HIGH";
  signal?: AbortSignal;
  onStreamText?: (accumulatedText: string, deltaText: string) => void;
}): Promise<{
  reply: string;
  instanceId: string;
  providerType: BuiltInProviderId;
  providerLabel: string;
  modelId: string;
  slotUsed: string;
  fallbackUsed: boolean;
}> {
  const {
    uid,
    capability,
    messages,
    systemInstruction,
    overrideInstanceId,
    overrideModelId,
    thinkingLevel,
    signal,
    onStreamText,
  } = params;

  const instances = await ensureUniversalProvidersInitialized(uid);
  const capDefaults = getCapabilityDefaults(uid);

  const capKey: UniversalCapabilityKey =
    capability === "reasoning"
      ? "reasoning"
      : capability === "vision"
        ? "vision"
        : capability === "video"
          ? "video"
          : "chat";

  const binding = capDefaults[capKey] || capDefaults.chat;
  const primaryInstanceId = overrideInstanceId || binding.providerInstanceId;
  const strictFreeOnly = Boolean(binding.strictFreeOnly) && !overrideInstanceId;

  const executeOnInstance = async (
    inst: UniversalProviderInstance,
    requestedModelId?: string
  ): Promise<{ reply: string; modelId: string; slotUsed: string }> => {
    if (!inst.enabled) {
      throw new ProviderRequestError(
        `${inst.displayName} is disabled in Settings.`,
        { errorType: "unsupported", statusCode: 400 }
      );
    }

    const models = getMergedModelsForInstance(uid, inst);
    let modelToUse = requestedModelId?.trim() || "";
    if (!modelToUse) {
      const selected = selectDefaultModelForCapability(models, capKey, {
        strictFreeOnly,
      });
      modelToUse = selected?.id || "";
    }

    if (
      strictFreeOnly &&
      inst.providerType === "openrouter" &&
      modelToUse &&
      !isFreeOpenRouterTextOnlyModel(modelToUse)
    ) {
      const freePick = selectDefaultModelForCapability(models, capKey, {
        strictFreeOnly: true,
      });
      modelToUse = freePick?.id || "openrouter/free";
    }

    const slots = await resolveOrderedExecutionSlots(uid, inst);
    if (slots.length === 0) {
      throw new ProviderRequestError(
        inst.requiresApiKey
          ? `${inst.displayName} API key is missing or needs attention. Check Settings > AI Providers & Models.`
          : `${inst.displayName} has no active slot available right now.`,
        { errorType: "auth", statusCode: 401 }
      );
    }

    const execOpts: GenerateResponseOptions = {
      requiredCapability: capability === "chat" ? "text_chat" : capability,
      preferredModelId: modelToUse || undefined,
      onStreamText,
    };

    let lastSlotError: Error | null = null;
    for (const { slot, apiKey, quotaId } of slots) {
      try {
        if (inst.protocol === "gemini_server") {
          const gp = new GeminiProvider();
          const res = await gp.generateResponse(
            messages,
            systemInstruction,
            {
              providerId: "gemini",
              apiKey: "",
              thinkingLevel:
                thinkingLevel || (capability === "reasoning" ? "HIGH" : "MEDIUM"),
              cacheScope: uid,
            },
            signal,
            execOpts
          );
          recordSlotSuccess(uid, quotaId, res.rateLimitHeaders);
          return {
            reply: res.reply,
            modelId: res.modelId || modelToUse || "gemini",
            slotUsed: slot.slotId,
          };
        }

        if (!modelToUse && inst.protocol !== "custom_http") {
          const discovered = await discoverInstanceModels({
            uid,
            instance: inst,
            apiKey,
            signal,
          }).catch(() => models);
          const picked = selectDefaultModelForCapability(discovered, capKey, {
            strictFreeOnly,
          });
          if (picked) {
            modelToUse = picked.id;
          }
        }

        if (!modelToUse && inst.protocol !== "custom_http") {
          throw new ProviderRequestError(
            `No compatible ${capability} model was discovered for ${inst.displayName}. Select or sync models in Settings.`,
            { errorType: "model", statusCode: 404 }
          );
        }

        if (inst.protocol === "openrouter") {
          const res = await executeOpenRouterChat({
            baseUrl: inst.baseUrl,
            apiKey,
            modelId: modelToUse,
            messages,
            systemInstruction,
            signal,
            options: execOpts,
          });
          recordSlotSuccess(uid, quotaId, res.rateLimitHeaders);
          return { reply: res.reply, modelId: res.modelId, slotUsed: slot.slotId };
        }

        if (inst.protocol === "anthropic_messages") {
          const res = await executeAnthropicMessages({
            baseUrl: inst.baseUrl,
            apiKey,
            modelId: modelToUse,
            messages,
            systemInstruction,
            signal,
            options: execOpts,
          });
          recordSlotSuccess(uid, quotaId, res.rateLimitHeaders);
          return { reply: res.reply, modelId: res.modelId, slotUsed: slot.slotId };
        }

        if (inst.protocol === "cloudflare_workers_ai") {
          const res = await executeCloudflareWorkersChat({
            accountId: inst.accountId,
            apiKey,
            modelId: modelToUse,
            messages,
            systemInstruction,
            signal,
            options: execOpts,
          });
          recordSlotSuccess(uid, quotaId);
          return { reply: res.reply, modelId: res.modelId, slotUsed: slot.slotId };
        }

        if (inst.protocol === "custom_http") {
          if (!inst.customHttp?.endpointUrl) {
            throw new ProviderRequestError(
              `${inst.displayName} Custom HTTP endpoint URL is missing.`,
              { errorType: "unsupported", statusCode: 400 }
            );
          }
          const lastUser = [...messages].reverse().find((m) => m.role === "user");
          const res = await executeCustomHttpRequest({
            config: inst.customHttp,
            apiKey,
            providerName: inst.displayName,
            modelId: modelToUse || "custom",
            prompt: lastUser?.content || "",
            systemInstruction,
            messages,
            signal,
          });
          const text = (res.text || "").trim();
          if (!text) {
            throw new ProviderRequestError(
              `${inst.displayName} returned an empty response.`,
              { errorType: "other" }
            );
          }
          onStreamText?.(text, text);
          recordSlotSuccess(uid, quotaId);
          return {
            reply: text,
            modelId: modelToUse || "custom_http",
            slotUsed: slot.slotId,
          };
        }

        // OpenAI Chat / Responses / HF Router / Groq / DeepSeek / Mistral / Together / Fireworks / OpenAI-Compatible
        const res = await executeOpenAICompatibleChat({
          baseUrl: inst.baseUrl,
          apiKey,
          providerName: inst.displayName,
          modelId: modelToUse,
          protocol: inst.protocol,
          messages,
          systemInstruction,
          signal,
          options: execOpts,
        });
        recordSlotSuccess(uid, quotaId, res.rateLimitHeaders);
        return { reply: res.reply, modelId: res.modelId, slotUsed: slot.slotId };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          throw err;
        }
        const typedErr =
          err instanceof ProviderRequestError
            ? err
            : new ProviderRequestError(
                err instanceof Error ? sanitizeSecretString(err.message) : "Request failed.",
                { errorType: "other" }
              );
        if (typedErr.errorType !== "unsupported") {
          recordSlotFailure(uid, quotaId, {
            errorType: typedErr.errorType,
            message: typedErr.message,
            retryAfterHeader: typedErr.retryAfterHeader,
            rateLimitHeaders: typedErr.rateLimitHeaders,
          });
        }
        lastSlotError = typedErr;
        // Rotate to next API key slot only on auth or rate-limit/quota errors
        if (typedErr.errorType !== "auth" && typedErr.errorType !== "quota") {
          throw typedErr;
        }
      }
    }

    throw lastSlotError || new Error(`${inst.displayName} failed.`);
  };

  const primaryInst = instances.find((p) => p.instanceId === primaryInstanceId);
  if (!primaryInst) {
    throw new Error(`Configured provider "${primaryInstanceId}" was not found.`);
  }

  let primaryError: Error | null = null;
  try {
    const primaryRes = await executeOnInstance(
      primaryInst,
      overrideModelId || binding.modelId
    );
    return {
      reply: primaryRes.reply,
      instanceId: primaryInst.instanceId,
      providerType: primaryInst.providerType,
      providerLabel: primaryInst.displayName,
      modelId: primaryRes.modelId,
      slotUsed: primaryRes.slotUsed,
      fallbackUsed: false,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    primaryError = err instanceof Error ? err : new Error(String(err));
  }

  const typedPrimary = primaryError as ProviderRequestError;
  const isQuotaOrAuth =
    typedPrimary?.errorType === "quota" ||
    typedPrimary?.errorType === "auth" ||
    typedPrimary?.statusCode === 429 ||
    typedPrimary?.statusCode === 402 ||
    typedPrimary?.statusCode === 401 ||
    typedPrimary?.statusCode === 403;

  // Strict Free Protection: never fall back from a free-tier failure to a paid model
  if (strictFreeOnly && isQuotaOrAuth) {
    throw primaryError;
  }

  const allowFallback =
    Boolean(binding.allowFallback) &&
    !overrideInstanceId &&
    (typedPrimary?.errorType === "quota" ||
      typedPrimary?.errorType === "unsupported" ||
      typedPrimary?.errorType === "network");

  if (allowFallback) {
    for (const candidate of instances) {
      if (candidate.instanceId === primaryInst.instanceId || !candidate.enabled) {
        continue;
      }
      if (!candidate.capabilities[capKey]) continue;
      if (strictFreeOnly) {
        const freeModels = filterModelsByCapability(
          getMergedModelsForInstance(uid, candidate),
          capKey,
          { freeOnly: true }
        );
        if (freeModels.length === 0) continue;
      }
      try {
        const fbRes = await executeOnInstance(candidate);
        return {
          reply: fbRes.reply,
          instanceId: candidate.instanceId,
          providerType: candidate.providerType,
          providerLabel: candidate.displayName,
          modelId: fbRes.modelId,
          slotUsed: fbRes.slotUsed,
          fallbackUsed: true,
        };
      } catch (fbErr) {
        if (fbErr instanceof DOMException && fbErr.name === "AbortError") {
          throw fbErr;
        }
      }
    }
  }

  throw primaryError;
}

export async function executeUniversalEmbeddings(params: {
  uid: string;
  input: string | string[];
  overrideInstanceId?: string;
  overrideModelId?: string;
  signal?: AbortSignal;
}): Promise<{
  vectors: number[][];
  modelId: string;
  instanceId: string;
}> {
  const instances = await ensureUniversalProvidersInitialized(params.uid);
  const capDefaults = getCapabilityDefaults(params.uid);
  const targetId =
    params.overrideInstanceId || capDefaults.embeddings.providerInstanceId;
  const inst = instances.find((p) => p.instanceId === targetId);
  if (!inst || !inst.enabled) {
    throw new Error(`Embeddings provider "${targetId}" is not available or disabled.`);
  }
  const modelId =
    params.overrideModelId ||
    capDefaults.embeddings.modelId ||
    selectDefaultModelForCapability(
      getMergedModelsForInstance(params.uid, inst),
      "embeddings"
    )?.id ||
    "text-embedding-3-small";

  const slots = await resolveOrderedExecutionSlots(params.uid, inst);
  if (slots.length === 0) {
    throw new Error(
      `${inst.displayName} API key is required for embeddings in Settings > AI Providers & Models.`
    );
  }
  const { slot, apiKey, quotaId } = slots[0];
  try {
    const out = await createOpenAICompatibleEmbeddings({
      baseUrl: inst.baseUrl,
      apiKey,
      providerName: inst.displayName,
      modelId,
      input: params.input,
      signal: params.signal,
    });
    recordSlotSuccess(params.uid, quotaId);
    return {
      vectors: out.vectors,
      modelId: out.modelId,
      instanceId: `${inst.instanceId}:${slot.slotId}`,
    };
  } catch (err) {
    recordSlotFailure(params.uid, quotaId, {
      errorType:
        err instanceof ProviderRequestError ? err.errorType : "other",
      message: err instanceof Error ? err.message : "Embeddings failed.",
    });
    throw err;
  }
}

export async function executeUniversalDirectImageGeneration(params: {
  uid: string;
  instanceId: string;
  modelId?: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  quality: ImageQualityTier;
  numberOfImages?: number;
  referenceImage?: { mimeType: string; base64Data: string };
  signal?: AbortSignal;
}): Promise<{
  images: Array<{ dataUrl: string; mimeType: string }>;
  modelId: string;
  instanceId: string;
  slotId: string;
  providerLabel: string;
}> {
  const instances = await ensureUniversalProvidersInitialized(params.uid);
  const inst = instances.find((p) => p.instanceId === params.instanceId);
  if (!inst || !inst.enabled) {
    throw new Error(`Image provider "${params.instanceId}" is disabled or not found.`);
  }

  const models = getMergedModelsForInstance(params.uid, inst);
  const modelId =
    params.modelId?.trim() ||
    selectDefaultModelForCapability(models, "image_generation")?.id ||
    "";

  if (!modelId && inst.protocol !== "custom_http") {
    throw new Error(
      `${inst.displayName} does not have an image generation model selected or available.`
    );
  }

  if (
    inst.providerType === "openrouter" &&
    isFreeOpenRouterTextOnlyModel(modelId)
  ) {
    throw new ProviderRequestError(
      `"${modelId}" is a text-only free model on OpenRouter and does not generate images. Use Cloudflare FLUX.1 Schnell (Free Tier) or choose a paid OpenRouter image model.`,
      { errorType: "unsupported", statusCode: 400 }
    );
  }

  const slots = await resolveOrderedExecutionSlots(params.uid, inst);
  if (slots.length === 0) {
    throw new ProviderRequestError(
      `${inst.displayName} API key is missing in Settings > AI Providers & Models.`,
      { errorType: "auth", statusCode: 401 }
    );
  }

  let lastErr: Error | null = null;
  for (const { slot, apiKey, quotaId } of slots) {
    try {
      let rawImages: Array<{ dataUrl: string; mimeType: string }> = [];
      let usedModelId = modelId;

      if (inst.providerType === "openrouter" || inst.protocol === "openrouter") {
        const res = await generateOpenRouterImage({
          baseUrl: inst.baseUrl,
          apiKey,
          modelId,
          prompt: params.prompt,
          aspectRatio: params.aspectRatio,
          quality: params.quality,
          referenceImage: params.referenceImage,
          signal: params.signal,
        });
        rawImages = [{ dataUrl: res.dataUrl, mimeType: res.mimeType }];
        usedModelId = res.modelId;
      } else if (
        inst.providerType === "huggingface" ||
        inst.protocol === "huggingface_inference"
      ) {
        const res = await generateHuggingFaceImage({
          apiKey,
          modelId,
          prompt: params.prompt,
          aspectRatio: params.aspectRatio,
          quality: params.quality,
          signal: params.signal,
        });
        rawImages = [{ dataUrl: res.dataUrl, mimeType: res.mimeType }];
        usedModelId = res.modelId;
      } else if (
        inst.providerType === "pollinations" ||
        inst.protocol === "pollinations"
      ) {
        const res = await generatePollinationsImage({
          apiKey,
          modelId,
          prompt: params.prompt,
          aspectRatio: params.aspectRatio,
          quality: params.quality,
          signal: params.signal,
        });
        rawImages = [{ dataUrl: res.dataUrl, mimeType: res.mimeType }];
        usedModelId = res.modelId;
      } else if (
        inst.providerType === "custom_http" ||
        inst.protocol === "custom_http"
      ) {
        if (!inst.customHttp?.endpointUrl) {
          throw new Error(`${inst.displayName} Custom HTTP endpoint URL is missing.`);
        }
        const res = await executeCustomHttpRequest({
          config: inst.customHttp,
          apiKey,
          providerName: inst.displayName,
          modelId: modelId || "custom",
          prompt: params.prompt,
          signal: params.signal,
        });
        if (!res.dataUrl) {
          throw new Error(`${inst.displayName} did not return image output.`);
        }
        rawImages = [{ dataUrl: res.dataUrl, mimeType: res.mimeType || "image/png" }];
      } else {
        // OpenAI / Together / OpenAI-Compatible Images API
        const res = await executeOpenAICompatibleImageGen({
          baseUrl: inst.baseUrl,
          apiKey,
          providerName: inst.displayName,
          modelId,
          prompt: params.prompt,
          aspectRatio: params.aspectRatio,
          quality: params.quality,
          numberOfImages: params.numberOfImages,
          referenceImage: params.referenceImage,
          signal: params.signal,
        });
        rawImages = res.images && res.images.length > 0
          ? res.images
          : [{ dataUrl: res.dataUrl, mimeType: res.mimeType }];
        usedModelId = res.modelId;
      }

      const validated: Array<{ dataUrl: string; mimeType: string }> = [];
      for (const item of rawImages) {
        const parts = extractDataUrlParts(item.dataUrl);
        const integrity = validateBase64ImageIntegrity(
          parts.base64Data,
          parts.mimeType || item.mimeType
        );
        if (!integrity.valid) {
          throw new Error(`Invalid image payload: ${integrity.reason}`);
        }
        validated.push({
          dataUrl: `data:${integrity.mimeType};base64,${integrity.base64Data}`,
          mimeType: integrity.mimeType,
        });
      }

      recordSlotSuccess(params.uid, quotaId);
      return {
        images: validated,
        modelId: usedModelId,
        instanceId: inst.instanceId,
        slotId: slot.slotId,
        providerLabel: inst.displayName,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      const typed =
        err instanceof ProviderRequestError
          ? err
          : new ProviderRequestError(
              err instanceof Error ? sanitizeSecretString(err.message) : "Image failed.",
              { errorType: "other" }
            );
      recordSlotFailure(params.uid, quotaId, {
        errorType: typed.errorType,
        message: typed.message,
        retryAfterHeader: typed.retryAfterHeader,
        rateLimitHeaders: typed.rateLimitHeaders,
      });
      lastErr = typed;
      if (typed.errorType !== "auth" && typed.errorType !== "quota") {
        throw typed;
      }
    }
  }

  throw lastErr || new Error(`${inst.displayName} image generation failed.`);
}

export async function transcribeWithUniversalStt(params: {
  uid: string;
  audioBlob: Blob;
  language?: string;
  overrideInstanceId?: string;
  overrideModelId?: string;
  signal?: AbortSignal;
}): Promise<{ text: string; modelId: string; instanceId: string }> {
  const instances = await ensureUniversalProvidersInitialized(params.uid);
  const capDefaults = getCapabilityDefaults(params.uid);
  const instanceId =
    params.overrideInstanceId || capDefaults.stt.providerInstanceId;
  if (!instanceId || instanceId === "device") {
    throw new Error(
      "Cloud STT requires selecting an OpenAI, Groq, or Fireworks Whisper provider in Capabilities > Voice Input (STT)."
    );
  }
  const inst = instances.find((p) => p.instanceId === instanceId);
  if (!inst || !inst.enabled) {
    throw new Error(`STT provider "${instanceId}" is not available or disabled.`);
  }
  const slots = await resolveOrderedExecutionSlots(params.uid, inst);
  if (slots.length === 0) {
    throw new Error(
      `${inst.displayName} API key is required for speech transcription.`
    );
  }
  const modelId =
    params.overrideModelId ||
    capDefaults.stt.modelId ||
    selectDefaultModelForCapability(
      getMergedModelsForInstance(params.uid, inst),
      "stt"
    )?.id ||
    (inst.providerType === "groq" ? "whisper-large-v3-turbo" : "whisper-1");

  const { slot, apiKey, quotaId } = slots[0];
  try {
    const out = await transcribeOpenAICompatibleAudio({
      baseUrl: inst.baseUrl,
      apiKey,
      providerName: inst.displayName,
      modelId,
      audioBlob: params.audioBlob,
      language: params.language,
      signal: params.signal,
    });
    recordSlotSuccess(params.uid, quotaId);
    return {
      text: out.text,
      modelId: out.modelId,
      instanceId: `${inst.instanceId}:${slot.slotId}`,
    };
  } catch (err) {
    recordSlotFailure(params.uid, quotaId, {
      errorType: err instanceof ProviderRequestError ? err.errorType : "other",
      message: err instanceof Error ? err.message : "STT failed.",
    });
    throw err;
  }
}

export async function synthesizeWithUniversalTts(params: {
  uid: string;
  instanceId: string;
  text: string;
  modelId?: string;
  voice?: string;
  speed?: number;
  signal?: AbortSignal;
}): Promise<{ audioDataUrl: string; mimeType: string }> {
  const instances = await ensureUniversalProvidersInitialized(params.uid);
  const inst = instances.find((p) => p.instanceId === params.instanceId);
  if (!inst || !inst.enabled) {
    throw new Error(`TTS provider "${params.instanceId}" is disabled or not found.`);
  }
  const slots = await resolveOrderedExecutionSlots(params.uid, inst);
  if (slots.length === 0) {
    throw new Error(`${inst.displayName} API key is required for TTS.`);
  }
  const { apiKey, quotaId } = slots[0];
  try {
    const out = await synthesizeOpenAICompatibleTts({
      baseUrl: inst.baseUrl,
      apiKey,
      providerName: inst.displayName,
      modelId: params.modelId,
      voice: params.voice,
      text: params.text,
      speed: params.speed,
      signal: params.signal,
    });
    recordSlotSuccess(params.uid, quotaId);
    return out;
  } catch (err) {
    recordSlotFailure(params.uid, quotaId, {
      errorType: err instanceof ProviderRequestError ? err.errorType : "other",
      message: err instanceof Error ? err.message : "TTS failed.",
    });
    throw err;
  }
}

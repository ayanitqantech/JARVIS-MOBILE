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
  ImageFileSettings,
  ImageQualityTier,
  ProviderApiKeySlot,
  ProviderCreditsSummary,
  ProviderMigrationDiagnostics,
  UniversalCapabilityKey,
  UniversalModelRecord,
  UniversalProviderInstance,
} from "../../types/jarvis";
import { validateBase64ImageIntegrity, extractDataUrlParts } from "../fileProcessor";
import {
  bootstrapDefaultCapabilities,
  getCapabilityDefaults,
  getImageFileSettings,
  getProviderMigrationDiagnostics,
  getRoutingPreferences,
  getStoredUniversalProviders,
  getVoiceApiSettings,
  hasStoredBucket,
  saveCapabilityDefaults,
  saveImageFileSettings,
  saveProviderMigrationDiagnostics,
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
  buildOrderedRoutingCandidates,
  classifyRoutingFailure,
  createSafeStreamGuard,
  recordDiagnosticEvent,
  recordTargetFailure,
  recordTargetSuccess,
} from "../routing/routingEngine";
import {
  computeCredentialFingerprint,
  estimateRequiredContextTokens,
  isAutoModelSelection,
  rankAndSelectModelsForRequest,
  recordLastRuntimeSelection,
  recordModelFailure,
  recordModelSuccess,
} from "../routing/dynamicModelRouter";
import {
  getLocalActiveProvider,
  getLocalApiKey,
  getLocalProviderPrefs,
  getScopedApiKey,
  getStorageMode,
  maskApiKey,
  readDirectUniversalSlotKeyWithStatus,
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
  discoverElevenLabsVoices,
  synthesizeElevenLabsTts,
} from "./adapters/elevenLabsAdapter";
import {
  discoverDirectGeminiModels,
  executeDirectGeminiChat,
  executeDirectGeminiImageGeneration,
} from "./adapters/geminiDirectAdapter";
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
import { isGatewayProviderType } from "./officialKeyLinks";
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
  getModelCatalogCacheStatus,
  isFreeOpenRouterTextOnlyModel,
  selectDefaultModelForCapability,
} from "./universalModelRegistry";

const BUILTIN_DEFAULT_ORDER: BuiltInProviderId[] = [
  "cloudflare",
  "gemini",
  "groq",
  "openai",
  "anthropic",
  "deepseek",
  "xai",
  "openrouter",
  "kilo_gateway",
  "omniroute",
  "mistral",
  "together",
  "fireworks",
  "huggingface",
  "pollinations",
  "elevenlabs",
];

/**
 * Single source of truth for whether a provider allows user-facing model selection.
 * Direct AI providers handle model discovery and selection dynamically internally.
 * Only AI Gateways (e.g. OpenRouter, Kilo Gateway, OmniRoute, Custom OpenAI-compatible)
 * expose user-selectable model dropdowns.
 */
export function isModelSelectableProvider(
  instance?: Pick<UniversalProviderInstance, "providerType"> | null
): boolean {
  if (!instance) return false;
  return isGatewayProviderType(instance.providerType);
}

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
  allowServerRelative = false,
  allowLocalHttp = false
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
    throw new Error(
      allowLocalHttp
        ? "Enter a valid URL (e.g. http://127.0.0.1:8080/v1 or https://api.example.com/v1)."
        : "Enter a valid HTTPS URL (e.g. https://api.example.com/v1)."
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials must not be embedded inside URLs.");
  }
  const host = parsed.hostname.toLowerCase();
  const isPrivateHost = PRIVATE_HOST_PATTERNS.some((re) => re.test(host));
  if (parsed.protocol === "http:") {
    if (!allowLocalHttp) {
      throw new Error("Provider endpoints must use HTTPS.");
    }
  } else if (parsed.protocol !== "https:") {
    throw new Error("Provider endpoints must use HTTPS.");
  }
  if (isPrivateHost && !allowLocalHttp) {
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

export function normalizeEndpointUrl(rawUrl?: string): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("/")) {
    return trimmed.replace(/\/+$/, "");
  }
  try {
    const parsed = new URL(trimmed);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${cleanPath}`;
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
}

function isDuplicateBuiltInInstance(
  inst: UniversalProviderInstance,
  canonical: UniversalProviderInstance
): boolean {
  if (inst.instanceId === canonical.instanceId) return false;
  if (inst.providerType !== canonical.providerType) return false;
  if (
    inst.providerType === "openai_compatible" ||
    inst.providerType === "custom_http"
  ) {
    return false;
  }
  if (inst.customHttp?.endpointUrl) return false;

  const tplDefault = normalizeEndpointUrl(
    UNIVERSAL_PROVIDER_TEMPLATES[inst.providerType]?.defaultBaseUrl || ""
  );
  const instUrl = normalizeEndpointUrl(inst.baseUrl);
  const canonicalUrl = normalizeEndpointUrl(canonical.baseUrl);
  return !instUrl || instUrl === tplDefault || (Boolean(canonicalUrl) && instUrl === canonicalUrl);
}

function remappedPreferencesForMergedDuplicates(
  uid: string,
  mergeMap: Map<string, string>
): void {
  if (mergeMap.size === 0) return;

  const capDefaults = getCapabilityDefaults(uid);
  const capPatch: Partial<CapabilityDefaultsMap> = {};
  (Object.keys(capDefaults) as UniversalCapabilityKey[]).forEach((cap) => {
    const binding = capDefaults[cap];
    const targetId = mergeMap.get(binding.providerInstanceId);
    if (targetId && targetId !== binding.providerInstanceId) {
      capPatch[cap] = {
        ...binding,
        providerInstanceId: targetId,
      };
    }
  });
  if (Object.keys(capPatch).length > 0) {
    saveCapabilityDefaults(uid, capPatch);
  }

  const imgSettings = getImageFileSettings(uid);
  const imgPatch: Partial<ImageFileSettings> = {};
  if (imgSettings.imageGenInstanceId && mergeMap.has(imgSettings.imageGenInstanceId)) {
    imgPatch.imageGenInstanceId = mergeMap.get(imgSettings.imageGenInstanceId);
  }
  if (mergeMap.has(imgSettings.visionProviderPreference)) {
    imgPatch.visionProviderPreference =
      mergeMap.get(imgSettings.visionProviderPreference) ||
      imgSettings.visionProviderPreference;
  }
  if (mergeMap.has(imgSettings.documentProviderPreference)) {
    imgPatch.documentProviderPreference =
      mergeMap.get(imgSettings.documentProviderPreference) ||
      imgSettings.documentProviderPreference;
  }
  if (Object.keys(imgPatch).length > 0) {
    saveImageFileSettings(uid, imgPatch, { skipCapabilitySync: true });
  }
}

async function deduplicateSameInstanceSlots(
  uid: string,
  inst: UniversalProviderInstance
): Promise<boolean> {
  const slots = inst.keySlots || [];
  if (slots.length <= 1) return false;

  const seenSlotIds = new Set<string>();
  const seenSecretValues = new Map<string, string>();
  const kept: ProviderApiKeySlot[] = [];
  let changed = false;

  // Sort so "primary" is inspected first and always preferred as canonical owner of an identical key
  const ordered = [...slots].sort((a, b) => {
    if (a.slotId === "primary" && b.slotId !== "primary") return -1;
    if (b.slotId === "primary" && a.slotId !== "primary") return 1;
    return (a.priority || 99) - (b.priority || 99);
  });

  for (const slot of ordered) {
    if (seenSlotIds.has(slot.slotId)) {
      changed = true;
      continue;
    }
    const read = await readDirectUniversalSlotKeyWithStatus(
      uid,
      inst.instanceId,
      slot.slotId
    );
    const val = read.value.trim();
    if (val) {
      const existingOwner = seenSecretValues.get(val);
      if (existingOwner) {
        // Duplicate exact secret in another slot of the same instance: drop redundant slot
        await removeUniversalSlotKey(uid, inst.instanceId, slot.slotId);
        if (inst.activeSlotId === slot.slotId) {
          inst.activeSlotId = existingOwner;
        }
        changed = true;
        continue;
      }
      seenSecretValues.set(val, slot.slotId);
    }
    seenSlotIds.add(slot.slotId);
    kept.push(slot);
  }

  if (changed) {
    inst.keySlots = kept.length > 0 ? kept : [ordered[0]];
    if (!inst.keySlots.some((s) => s.slotId === inst.activeSlotId)) {
      inst.activeSlotId = inst.keySlots[0].slotId;
    }
  }
  return changed;
}

async function readLegacySourceSecret(
  uid: string,
  sourceSlot: string
): Promise<string> {
  switch (sourceSlot) {
    case "groq":
      return (await getLocalApiKey(uid, "groq")).trim();
    case "openai":
      return (await getLocalApiKey(uid, "openai")).trim();
    case "cloudflare_api_token":
      return (await getScopedApiKey(uid, "cloudflare_api_token")).trim();
    case "voice_elevenlabs":
      return (await getScopedApiKey(uid, "voice_elevenlabs")).trim();
    case "voice_openai":
      return (await getScopedApiKey(uid, "voice_openai")).trim();
    default:
      return "";
  }
}

async function migrateLegacySecretIntoSlot(params: {
  uid: string;
  targetInst: UniversalProviderInstance;
  targetSlotId: string;
  sourceSlot: string;
  legacySecret: string;
  storageMode: import("../../types/jarvis").KeyStorageMode;
  diagnostics: ProviderMigrationDiagnostics;
}): Promise<{ changed: boolean; diagnosticsChanged: boolean }> {
  const {
    uid,
    targetInst,
    targetSlotId,
    sourceSlot,
    legacySecret,
    storageMode,
    diagnostics,
  } = params;
  const legacyKey = legacySecret.trim();
  if (!legacyKey) {
    return { changed: false, diagnosticsChanged: false };
  }

  let changed = false;
  let diagnosticsChanged = false;

  // Ensure primary slot object exists on instance metadata
  let slotMeta = targetInst.keySlots.find((s) => s.slotId === targetSlotId);
  if (!slotMeta) {
    slotMeta = {
      slotId: targetSlotId,
      label: "Primary Key",
      enabled: true,
      priority: 1,
      hasKey: false,
      maskedKey: "",
      storageMode,
      lastStatus: "untested",
    };
    targetInst.keySlots = [slotMeta, ...targetInst.keySlots];
    changed = true;
  }

  const directRead = await readDirectUniversalSlotKeyWithStatus(
    uid,
    targetInst.instanceId,
    targetSlotId
  );
  if (
    directRead.status === "corrupted" ||
    directRead.status === "key_invalidated" ||
    directRead.status === "decryption_failed"
  ) {
    // Do not overwrite corrupted keystore entries automatically
    return { changed: false, diagnosticsChanged: false };
  }

  const directKey = directRead.value.trim();

  if (!directKey) {
    // Write into canonical universal slot and verify readback before marking metadata
    await setUniversalSlotKey(uid, targetInst.instanceId, targetSlotId, legacyKey);
    const verified = await readDirectUniversalSlotKeyWithStatus(
      uid,
      targetInst.instanceId,
      targetSlotId
    );
    if (verified.value.trim() !== legacyKey) {
      throw new Error(
        `Credential migration verification failed for ${targetInst.displayName}. Legacy key preserved.`
      );
    }
    slotMeta.hasKey = true;
    slotMeta.maskedKey = maskApiKey(legacyKey);
    slotMeta.storageMode = storageMode;
    if (targetInst.connectionStatus === "missing_key") {
      targetInst.connectionStatus = "configured";
      targetInst.lastStatusMessage = `Migrated saved ${targetInst.displayName} credential.`;
    }
    changed = true;

    if (!diagnostics.migratedSources.includes(sourceSlot)) {
      diagnostics.migratedSources.push(sourceSlot);
      diagnosticsChanged = true;
    }
    return { changed, diagnosticsChanged };
  }

  if (directKey === legacyKey) {
    const masked = maskApiKey(directKey);
    if (!slotMeta.hasKey || slotMeta.maskedKey !== masked) {
      slotMeta.hasKey = true;
      slotMeta.maskedKey = masked;
      slotMeta.storageMode = storageMode;
      changed = true;
    }
    if (targetInst.connectionStatus === "missing_key") {
      targetInst.connectionStatus = "configured";
      targetInst.lastStatusMessage = `Migrated saved ${targetInst.displayName} credential.`;
      changed = true;
    }
    if (!diagnostics.migratedSources.includes(sourceSlot)) {
      diagnostics.migratedSources.push(sourceSlot);
      diagnosticsChanged = true;
    }
    return { changed, diagnosticsChanged };
  }

  // Both canonical and legacy slots hold different non-empty keys!
  // If this legacy source was already cleanly migrated in an earlier run and has no unresolved conflict,
  // the user intentionally updated the canonical slot afterward — keep both without raising a false conflict.
  const existingConflict = diagnostics.conflicts.find(
    (c) =>
      c.sourceSlot === sourceSlot &&
      c.targetInstanceId === targetInst.instanceId &&
      c.targetSlotId === targetSlotId
  );
  if (
    diagnostics.migratedSources.includes(sourceSlot) &&
    (!existingConflict || existingConflict.resolved)
  ) {
    return { changed: false, diagnosticsChanged: false };
  }

  // First check if another slot on targetInst already holds legacyKey (previously imported as backup).
  for (const existingSlot of targetInst.keySlots) {
    if (existingSlot.slotId === targetSlotId) continue;
    const altRead = await readDirectUniversalSlotKeyWithStatus(
      uid,
      targetInst.instanceId,
      existingSlot.slotId
    );
    if (altRead.value.trim() === legacyKey) {
      return { changed: false, diagnosticsChanged: false };
    }
  }

  const maskedLegacy = maskApiKey(legacyKey);
  const maskedCanonical = maskApiKey(directKey);

  if (!existingConflict) {
    diagnostics.conflicts.push({
      id: `conflict_${sanitizeSegment(sourceSlot)}_${sanitizeSegment(targetInst.instanceId)}`,
      sourceSlot,
      targetInstanceId: targetInst.instanceId,
      targetSlotId,
      maskedLegacyKey: maskedLegacy,
      maskedCanonicalKey: maskedCanonical,
      detectedAtMs: Date.now(),
      resolved: false,
    });
    diagnosticsChanged = true;
  } else if (
    existingConflict.maskedLegacyKey !== maskedLegacy ||
    existingConflict.maskedCanonicalKey !== maskedCanonical
  ) {
    existingConflict.maskedLegacyKey = maskedLegacy;
    existingConflict.maskedCanonicalKey = maskedCanonical;
    existingConflict.detectedAtMs = Date.now();
    existingConflict.resolved = false;
    existingConflict.resolution = undefined;
    diagnosticsChanged = true;
  }

  return { changed, diagnosticsChanged };
}

export function getMigrationDiagnosticsSnapshot(
  uid: string
): ProviderMigrationDiagnostics {
  return getProviderMigrationDiagnostics(uid);
}

export async function resolveCredentialMigrationConflict(
  uid: string,
  conflictId: string,
  resolution: "keep_canonical" | "import_secondary" | "replace_primary"
): Promise<{
  diagnostics: ProviderMigrationDiagnostics;
  providers: UniversalProviderInstance[];
}> {
  const providers = await ensureUniversalProvidersInitialized(uid);
  const diagnostics = getProviderMigrationDiagnostics(uid);
  const conflict = diagnostics.conflicts.find((c) => c.id === conflictId);
  if (!conflict) {
    throw new Error("Credential conflict record was not found.");
  }

  const inst = providers.find((p) => p.instanceId === conflict.targetInstanceId);
  if (!inst) {
    throw new Error(`Provider "${conflict.targetInstanceId}" was not found.`);
  }

  if (resolution === "keep_canonical") {
    conflict.resolved = true;
    conflict.resolution = "kept_canonical";
    diagnostics.lastRunAtMs = Date.now();
    saveProviderMigrationDiagnostics(uid, diagnostics);
    return { diagnostics, providers };
  }

  const legacyKey = await readLegacySourceSecret(uid, conflict.sourceSlot);
  if (!legacyKey) {
    conflict.resolved = true;
    conflict.resolution = "kept_canonical";
    diagnostics.lastRunAtMs = Date.now();
    saveProviderMigrationDiagnostics(uid, diagnostics);
    return { diagnostics, providers };
  }

  if (resolution === "import_secondary") {
    const existingIds = new Set((inst.keySlots || []).map((s) => s.slotId));
    let candidateId = `legacy_${sanitizeSegment(conflict.sourceSlot)}`;
    let counter = 2;
    while (existingIds.has(candidateId)) {
      candidateId = `legacy_${sanitizeSegment(conflict.sourceSlot)}_${counter}`;
      counter += 1;
    }
    await saveProviderKeySlot(uid, inst.instanceId, {
      slotId: candidateId,
      label: `Imported (${conflict.sourceSlot})`,
      apiKey: legacyKey,
      enabled: true,
      priority: (inst.keySlots?.length || 1) + 1,
      makePrimary: false,
    });
    const verified = await readDirectUniversalSlotKeyWithStatus(
      uid,
      inst.instanceId,
      candidateId
    );
    if (verified.value.trim() !== legacyKey) {
      throw new Error("Failed to verify imported backup slot key.");
    }
    conflict.resolved = true;
    conflict.resolution = "imported_secondary";
  } else if (resolution === "replace_primary") {
    // Preserve previous canonical primary key in a backup slot so zero secrets are ever lost
    const currentCanonical = (
      await readDirectUniversalSlotKeyWithStatus(
        uid,
        inst.instanceId,
        conflict.targetSlotId
      )
    ).value.trim();

    await saveProviderKeySlot(uid, inst.instanceId, {
      slotId: conflict.targetSlotId,
      label: "Primary Key",
      apiKey: legacyKey,
      enabled: true,
      priority: 1,
      makePrimary: true,
    });

    if (currentCanonical && currentCanonical !== legacyKey) {
      const existingIds = new Set((inst.keySlots || []).map((s) => s.slotId));
      let backupId = "previous_primary_backup";
      let counter = 2;
      while (existingIds.has(backupId)) {
        backupId = `previous_primary_backup_${counter}`;
        counter += 1;
      }
      await saveProviderKeySlot(uid, inst.instanceId, {
        slotId: backupId,
        label: "Previous Primary Backup",
        apiKey: currentCanonical,
        enabled: true,
        priority: (inst.keySlots?.length || 1) + 1,
        makePrimary: false,
      });
    }
    conflict.resolved = true;
    conflict.resolution = "replaced_primary";
  }

  if (!diagnostics.migratedSources.includes(conflict.sourceSlot)) {
    diagnostics.migratedSources.push(conflict.sourceSlot);
  }
  diagnostics.lastRunAtMs = Date.now();
  saveProviderMigrationDiagnostics(uid, diagnostics);
  return {
    diagnostics,
    providers: getStoredUniversalProviders(uid),
  };
}

export async function ensureUniversalProvidersInitialized(
  uid: string
): Promise<UniversalProviderInstance[]> {
  const hadCapabilityDefaultsBucket = hasStoredBucket(uid, "capability_defaults");
  const hadVoiceSettingsBucket = hasStoredBucket(uid, "voice_settings");
  bootstrapDefaultCapabilities(uid);

  const existing = getStoredUniversalProviders(uid);
  const byId = new Map<string, UniversalProviderInstance>();
  const extraNonDuplicateInstances: UniversalProviderInstance[] = [];
  const duplicateCandidates: UniversalProviderInstance[] = [];

  for (const inst of existing) {
    if (!inst || typeof inst.instanceId !== "string") continue;
    if (
      BUILTIN_DEFAULT_ORDER.includes(inst.providerType) &&
      inst.instanceId === inst.providerType
    ) {
      byId.set(inst.instanceId, inst);
    } else {
      duplicateCandidates.push(inst);
    }
  }

  let changed = existing.length === 0;
  for (const providerType of BUILTIN_DEFAULT_ORDER) {
    const tpl = UNIVERSAL_PROVIDER_TEMPLATES[providerType];
    const current = byId.get(providerType);
    if (!current) {
      byId.set(providerType, makeDefaultInstanceFromTemplate(providerType));
      changed = true;
    } else {
      // Migrate legacy Server-Managed Gemini instances to Direct BYOK Gemini
      if (
        providerType === "gemini" &&
        (current.serverManaged || current.protocol === "gemini_server" || current.baseUrl === "/api/gemini")
      ) {
        current.serverManaged = false;
        current.requiresApiKey = true;
        current.protocol = "gemini_direct";
        current.baseUrl = tpl.defaultBaseUrl;
        current.keySlots = (current.keySlots || []).map((slot) =>
          slot.storageMode === "server_managed" || slot.maskedKey === "Server-Managed"
            ? {
                ...slot,
                hasKey: false,
                maskedKey: "",
                storageMode: getStorageMode(),
                lastStatus: "untested",
              }
            : slot
        );
        const anyRealKey = current.keySlots.some((s) => s.hasKey);
        if (!anyRealKey) {
          current.connectionStatus = "missing_key";
          current.lastStatusMessage =
            "Add your Google AI Studio API key to connect directly.";
        }
        changed = true;
      }
      // Keep built-in capability flags aligned with canonical template
      const capsDiff = (Object.keys(tpl.capabilities) as Array<keyof typeof tpl.capabilities>).some(
        (k) => Boolean(current.capabilities?.[k]) !== Boolean(tpl.capabilities[k])
      );
      if (capsDiff || current.builtIn === false) {
        current.capabilities = { ...tpl.capabilities };
        current.builtIn = true;
        changed = true;
      }
    }
  }

  const diagnostics = getProviderMigrationDiagnostics(uid);
  let diagnosticsChanged = false;
  const storageMode = getStorageMode();
  const mergeMap = new Map<string, string>();

  // Reconcile duplicate built-in instances safely into canonical instances
  for (const cand of duplicateCandidates) {
    const canonical = byId.get(cand.providerType);
    if (!canonical || !isDuplicateBuiltInInstance(cand, canonical)) {
      extraNonDuplicateInstances.push(cand);
      continue;
    }

    changed = true;
    mergeMap.set(cand.instanceId, canonical.instanceId);

    // Collect direct secret values already stored on canonical to prevent duplicate keys
    const canonicalSecrets = new Set<string>();
    for (const cSlot of canonical.keySlots || []) {
      const read = await readDirectUniversalSlotKeyWithStatus(
        uid,
        canonical.instanceId,
        cSlot.slotId
      );
      if (read.value.trim()) {
        canonicalSecrets.add(read.value.trim());
      }
    }

    for (const dupSlot of cand.keySlots || []) {
      const dupRead = await readDirectUniversalSlotKeyWithStatus(
        uid,
        cand.instanceId,
        dupSlot.slotId
      );
      const dupVal = dupRead.value.trim();
      if (!dupVal) continue;

      if (!canonicalSecrets.has(dupVal)) {
        const primarySlot = canonical.keySlots.find((s) => s.slotId === "primary");
        const primaryRead = primarySlot
          ? await readDirectUniversalSlotKeyWithStatus(
              uid,
              canonical.instanceId,
              "primary"
            )
          : null;

        if (
          (dupSlot.slotId === "primary" || dupSlot.slotId === "default") &&
          primarySlot &&
          !primaryRead?.value.trim()
        ) {
          await setUniversalSlotKey(uid, canonical.instanceId, "primary", dupVal);
          const verified = await readDirectUniversalSlotKeyWithStatus(
            uid,
            canonical.instanceId,
            "primary"
          );
          if (verified.value.trim() === dupVal) {
            primarySlot.hasKey = true;
            primarySlot.maskedKey = maskApiKey(dupVal);
            primarySlot.storageMode = storageMode;
            primarySlot.enabled = dupSlot.enabled;
            canonicalSecrets.add(dupVal);
            await removeUniversalSlotKey(uid, cand.instanceId, dupSlot.slotId);
          }
        } else {
          const existingIds = new Set(canonical.keySlots.map((s) => s.slotId));
          let targetId = `imported_${sanitizeSegment(dupSlot.slotId)}`;
          let idx = 2;
          while (existingIds.has(targetId)) {
            targetId = `imported_${sanitizeSegment(dupSlot.slotId)}_${idx}`;
            idx += 1;
          }
          await setUniversalSlotKey(uid, canonical.instanceId, targetId, dupVal);
          const verified = await readDirectUniversalSlotKeyWithStatus(
            uid,
            canonical.instanceId,
            targetId
          );
          if (verified.value.trim() === dupVal) {
            canonical.keySlots.push({
              slotId: targetId,
              label: dupSlot.label || `Imported (${cand.displayName})`,
              enabled: dupSlot.enabled,
              priority: canonical.keySlots.length + 1,
              hasKey: true,
              maskedKey: maskApiKey(dupVal),
              storageMode,
              lastStatus: dupSlot.lastStatus || "untested",
            });
            canonicalSecrets.add(dupVal);
            await removeUniversalSlotKey(uid, cand.instanceId, dupSlot.slotId);
          }
        }
      } else {
        // Canonical already holds identical secret: safe to clean up duplicate's slot copy
        await removeUniversalSlotKey(uid, cand.instanceId, dupSlot.slotId);
      }
    }

    if (!canonical.accountId && cand.accountId) {
      canonical.accountId = cand.accountId;
    }
    if (
      (canonical.discoveredModels || []).length === 0 &&
      (cand.discoveredModels || []).length > 0
    ) {
      canonical.discoveredModels = cand.discoveredModels;
      canonical.lastModelRefreshMs = cand.lastModelRefreshMs;
    }
    if (cand.enabled) {
      canonical.enabled = true;
    }

    const activeCanonicalSlot = canonical.keySlots.find(
      (s) => s.slotId === canonical.activeSlotId
    );
    if (!activeCanonicalSlot?.hasKey) {
      const keyedSlot = canonical.keySlots.find((s) => s.enabled && s.hasKey);
      if (keyedSlot) {
        canonical.activeSlotId = keyedSlot.slotId;
      }
    }
    if (
      canonical.connectionStatus === "missing_key" &&
      canonical.keySlots.some((s) => s.enabled && s.hasKey)
    ) {
      canonical.connectionStatus = "configured";
      canonical.lastStatusMessage = `Merged duplicate ${cand.displayName} configuration.`;
    }

    diagnostics.duplicateInstancesMerged.push({
      fromId: cand.instanceId,
      intoId: canonical.instanceId,
      displayName: cand.displayName,
      mergedAtMs: Date.now(),
    });
    diagnosticsChanged = true;
  }

  remappedPreferencesForMergedDuplicates(uid, mergeMap);

  const allInstances = [
    ...Array.from(byId.values()),
    ...extraNonDuplicateInstances,
  ];

  // Deduplicate duplicate key slots / duplicate secret values within any single instance
  for (const inst of allInstances) {
    if (await deduplicateSameInstanceSlots(uid, inst)) {
      changed = true;
    }
  }

  // Safely migrate legacy credentials into canonical Universal Provider primary slots
  const groqInst = byId.get("groq");
  if (groqInst) {
    const legacyGroq = await getLocalApiKey(uid, "groq");
    const mig = await migrateLegacySecretIntoSlot({
      uid,
      targetInst: groqInst,
      targetSlotId: "primary",
      sourceSlot: "groq",
      legacySecret: legacyGroq,
      storageMode,
      diagnostics,
    });
    if (mig.changed) changed = true;
    if (mig.diagnosticsChanged) diagnosticsChanged = true;

    const legacyPrefs = getLocalProviderPrefs(uid, "groq");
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
    const legacyOpenai = await getLocalApiKey(uid, "openai");
    const mig = await migrateLegacySecretIntoSlot({
      uid,
      targetInst: openaiInst,
      targetSlotId: "primary",
      sourceSlot: "openai",
      legacySecret: legacyOpenai,
      storageMode,
      diagnostics,
    });
    if (mig.changed) changed = true;
    if (mig.diagnosticsChanged) diagnosticsChanged = true;

    // Also migrate legacy Voice OpenAI key cleanly (or flag conflict if different from Chat OpenAI key)
    const legacyVoiceOpenai = await getScopedApiKey(uid, "voice_openai");
    if (legacyVoiceOpenai.trim()) {
      const voiceMig = await migrateLegacySecretIntoSlot({
        uid,
        targetInst: openaiInst,
        targetSlotId: "primary",
        sourceSlot: "voice_openai",
        legacySecret: legacyVoiceOpenai,
        storageMode,
        diagnostics,
      });
      if (voiceMig.changed) changed = true;
      if (voiceMig.diagnosticsChanged) diagnosticsChanged = true;
    }

    const legacyPrefs = getLocalProviderPrefs(uid, "openai");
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
    if (imgPrefs.cloudflareAccountId && !cfInst.accountId) {
      cfInst.accountId = imgPrefs.cloudflareAccountId;
      changed = true;
    }
    const cfToken = await getScopedApiKey(uid, "cloudflare_api_token");
    const mig = await migrateLegacySecretIntoSlot({
      uid,
      targetInst: cfInst,
      targetSlotId: "primary",
      sourceSlot: "cloudflare_api_token",
      legacySecret: cfToken,
      storageMode,
      diagnostics,
    });
    if (mig.changed) changed = true;
    if (mig.diagnosticsChanged) diagnosticsChanged = true;
  }

  const elevenInst = byId.get("elevenlabs");
  if (elevenInst) {
    const legacyEleven = await getScopedApiKey(uid, "voice_elevenlabs");
    const mig = await migrateLegacySecretIntoSlot({
      uid,
      targetInst: elevenInst,
      targetSlotId: "primary",
      sourceSlot: "voice_elevenlabs",
      legacySecret: legacyEleven,
      storageMode,
      diagnostics,
    });
    if (mig.changed) changed = true;
    if (mig.diagnosticsChanged) diagnosticsChanged = true;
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
    saveCapabilityDefaults(uid, {
      chat: {
        providerInstanceId: legacyActive,
        modelId: "",
        protocol: targetInst?.protocol,
        allowFallback: capDefaults.chat.allowFallback,
      },
    });
  }

  // Sync legacy voice_settings into capabilityDefaults.tts when migrating an older account
  if (!hadCapabilityDefaultsBucket && hadVoiceSettingsBucket) {
    const voicePrefs = getVoiceApiSettings(uid);
    if (voicePrefs.providerId && voicePrefs.providerId !== "device") {
      const ttsInst = byId.get(voicePrefs.providerId);
      saveCapabilityDefaults(uid, {
        tts: {
          providerInstanceId: voicePrefs.providerId,
          modelId:
            voicePrefs.providerId === "openai"
              ? selectDefaultModelForCapability(
                  ttsInst ? getMergedModelsForInstance(uid, ttsInst) : [],
                  "tts"
                )?.id || ""
              : voicePrefs.voiceOptionId ||
                selectDefaultModelForCapability(
                  ttsInst ? getMergedModelsForInstance(uid, ttsInst) : [],
                  "tts"
                )?.id ||
                "",
          protocol: ttsInst?.protocol,
          allowFallback: voicePrefs.fallbackToDevice,
        },
      });
    }
  }

  if (diagnosticsChanged || diagnostics.lastRunAtMs === 0) {
    diagnostics.lastRunAtMs = Date.now();
    saveProviderMigrationDiagnostics(uid, diagnostics);
  }

  if (changed) {
    return saveStoredUniversalProviders(uid, allInstances);
  }
  return allInstances;
}

export function isAutoProviderSelection(instanceId?: string | null): boolean {
  if (!instanceId) return true;
  const normalized = instanceId.trim().toLowerCase();
  return normalized === "" || normalized === "auto";
}

export function hasUsableProviderCredential(inst: UniversalProviderInstance): boolean {
  if (inst.providerType === "cloudflare") {
    return Array.isArray(inst.keySlots) && inst.keySlots.some((s) => s.enabled && s.hasKey);
  }
  if (!inst.requiresApiKey) return true;
  return Array.isArray(inst.keySlots) && inst.keySlots.some((s) => s.enabled && s.hasKey);
}

/**
 * Computes the ordered list of configured, enabled, and capable providers
 * for Auto mode without assuming Gemini (or any single provider) exists.
 */
export function resolveEligibleAutoProviders(params: {
  uid: string;
  instances: UniversalProviderInstance[];
  capability: "chat" | "reasoning" | "vision" | "document_analysis" | "video";
  capKey: UniversalCapabilityKey;
  strictFreeOnly?: boolean;
}): UniversalProviderInstance[] {
  const routingPrefs = getRoutingPreferences(params.uid);
  return buildOrderedRoutingCandidates({
    uid: params.uid,
    instances: params.instances,
    prefs: routingPrefs,
    filterEligible: (inst) => {
      if (!inst.enabled) return false;
      if (!isTextCapabilitySupportedByInstance(inst, params.capKey, params.capability)) {
        return false;
      }
      if (!hasUsableProviderCredential(inst)) return false;
      if (params.strictFreeOnly) {
        const freeModels = filterModelsByCapability(
          getMergedModelsForInstance(params.uid, inst),
          params.capKey,
          { freeOnly: true }
        );
        return freeModels.length > 0;
      }
      return true;
    },
  });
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
  saveCapabilityDefaults(uid, {
    chat: {
      providerInstanceId: providerId,
      modelId: "",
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

  // Direct AI providers never store permanent manual model bindings (except TTS voice profile IDs).
  const isDirectProvider = Boolean(inst && !isModelSelectableProvider(inst));
  const shouldClearModelBinding =
    isDirectProvider && capability !== "tts" && inst?.protocol !== "custom_http";

  const normalizedBinding: CapabilityDefaultBinding = {
    ...binding,
    modelId: shouldClearModelBinding ? "" : binding.modelId,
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
        fallbackToDevice: binding.allowFallback,
      });
    } else if (binding.providerInstanceId === "gemini") {
      saveVoiceApiSettings(uid, {
        providerId: "gemini",
        voiceOptionId: binding.modelId || "Kore",
        fallbackToDevice: binding.allowFallback,
      });
    } else if (binding.providerInstanceId === "elevenlabs") {
      saveVoiceApiSettings(uid, {
        providerId: "elevenlabs",
        voiceOptionId: binding.modelId || "EXAVITQu4vr4xnSDxMaL",
        fallbackToDevice: binding.allowFallback,
      });
    } else if (binding.providerInstanceId === "openai") {
      saveVoiceApiSettings(uid, {
        providerId: "openai",
        voiceOptionId: currentVoice.voiceOptionId || "alloy",
        fallbackToDevice: binding.allowFallback,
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

  // Prevent accidental duplicate built-in provider entries sharing the default/identical endpoint
  if (
    params.providerType !== "openai_compatible" &&
    params.providerType !== "custom_http"
  ) {
    const normNewUrl = normalizeEndpointUrl(validatedUrl);
    const normTplDefault = normalizeEndpointUrl(tpl.defaultBaseUrl);
    const matchingExisting = list.find(
      (p) =>
        p.providerType === params.providerType &&
        (normalizeEndpointUrl(p.baseUrl) === normNewUrl ||
          normNewUrl === normTplDefault)
    );
    if (matchingExisting) {
      if (normNewUrl === normTplDefault || !normNewUrl) {
        throw new Error(
          `${tpl.displayName} is already configured. Open Configure on its provider card to add extra API key slots, or provide a different custom HTTPS base URL.`
        );
      }
      if (normalizeEndpointUrl(matchingExisting.baseUrl) === normNewUrl) {
        throw new Error(
          `An endpoint for ${tpl.displayName} (${validatedUrl}) is already configured under "${matchingExisting.displayName}".`
        );
      }
    }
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
      | "displayName"
      | "enabled"
      | "protocol"
      | "baseUrl"
      | "accountId"
      | "customHttp"
      | "capabilities"
      | "customKeyUrl"
      | "allowLocalHttp"
      | "priority"
      | "selectedModelId"
    >
  >
): Promise<UniversalProviderInstance> {
  const list = await ensureUniversalProvidersInitialized(uid);
  const idx = list.findIndex((p) => p.instanceId === instanceId);
  if (idx === -1) {
    throw new Error(`Provider instance "${instanceId}" not found.`);
  }
  const current = list[idx];
  const effectiveAllowLocalHttp =
    patch.allowLocalHttp !== undefined
      ? Boolean(patch.allowLocalHttp)
      : Boolean(current.allowLocalHttp);
  const nextBaseUrl =
    patch.baseUrl !== undefined
      ? assertSafeUniversalBaseUrl(
          patch.baseUrl,
          false,
          effectiveAllowLocalHttp && current.providerType === "omniroute"
        )
      : current.baseUrl;

  let nextCustomHttp = current.customHttp;
  if (patch.customHttp) {
    const endpoint = assertSafeUniversalBaseUrl(
      patch.customHttp.endpointUrl || nextBaseUrl || "",
      false,
      effectiveAllowLocalHttp && current.providerType === "omniroute"
    );
    nextCustomHttp = {
      ...DEFAULT_CUSTOM_HTTP_CONFIG,
      ...(current.customHttp || {}),
      ...patch.customHttp,
      endpointUrl: endpoint,
      modelsEndpointUrl: patch.customHttp.modelsEndpointUrl
        ? assertSafeUniversalBaseUrl(
            patch.customHttp.modelsEndpointUrl,
            false,
            effectiveAllowLocalHttp && current.providerType === "omniroute"
          )
        : "",
    };
  }

  let nextCustomKeyUrl = current.customKeyUrl;
  if (patch.customKeyUrl !== undefined) {
    const trimmedKeyUrl = patch.customKeyUrl.trim();
    nextCustomKeyUrl = trimmedKeyUrl
      ? assertSafeUniversalBaseUrl(trimmedKeyUrl, false, false)
      : undefined;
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
    customKeyUrl: nextCustomKeyUrl,
    allowLocalHttp: effectiveAllowLocalHttp,
    selectedModelId: isModelSelectableProvider(current)
      ? patch.selectedModelId !== undefined
        ? patch.selectedModelId.trim() || undefined
        : current.selectedModelId
      : undefined,
    updatedAtMs: Date.now(),
  };

  if (
    patch.baseUrl !== undefined ||
    patch.protocol !== undefined ||
    patch.customHttp !== undefined
  ) {
    for (const slot of updated.keySlots || []) {
      resetSlotAttention(uid, buildQuotaIdForUniversalSlot(instanceId, slot.slotId));
    }
    if (updated.connectionStatus === "error") {
      updated.connectionStatus = updated.keySlots.some((s) => s.enabled && s.hasKey)
        ? "configured"
        : updated.serverManaged
          ? "server_ready"
          : updated.requiresApiKey
            ? "missing_key"
            : "configured";
      updated.lastStatusMessage = "Configuration updated. Ready to verify.";
    }
  }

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
      modelId: "",
      protocol: "cloudflare_workers_ai",
      allowFallback: false,
      strictFreeOnly: true,
    };
  }
  (["chat", "reasoning", "vision", "tts", "stt", "video", "embeddings"] as const).forEach(
    (cap) => {
      if (caps[cap].providerInstanceId === instanceId) {
        patch[cap] = {
          providerInstanceId: cap === "tts" || cap === "stt" ? "device" : "auto",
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
    label?: string;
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
  } else if (params.enabled === true || params.makePrimary === true) {
    resetSlotAttention(uid, buildQuotaIdForUniversalSlot(instanceId, slotId));
  }

  const existingSlotIdx = inst.keySlots.findIndex((s) => s.slotId === slotId);
  const storageMode = inst.serverManaged ? "server_managed" : getStorageMode();
  const prevSlot = existingSlotIdx >= 0 ? inst.keySlots[existingSlotIdx] : undefined;
  const reactivated = Boolean(
    !trimmedKey && (params.enabled === true || params.makePrimary === true)
  );
  const nextSlot: ProviderApiKeySlot = {
    slotId,
    label:
      (params.label || "").trim() ||
      prevSlot?.label ||
      (slotId === "primary" ? "Primary Key" : `Key ${inst.keySlots.length + 1}`),
    enabled: params.enabled ?? prevSlot?.enabled ?? true,
    priority: params.priority ?? prevSlot?.priority ?? inst.keySlots.length + 1,
    hasKey: Boolean(trimmedKey) || Boolean(prevSlot?.hasKey) || Boolean(inst.serverManaged),
    maskedKey: trimmedKey
      ? maskApiKey(trimmedKey)
      : prevSlot?.maskedKey || "",
    storageMode,
    lastStatus: trimmedKey
      ? "untested"
      : reactivated && prevSlot?.lastStatus !== "connected"
        ? "untested"
        : prevSlot?.lastStatus || "untested",
    lastErrorMessage: trimmedKey || reactivated ? undefined : prevSlot?.lastErrorMessage,
    cooldownUntilMs: trimmedKey || reactivated ? null : prevSlot?.cooldownUntilMs ?? null,
  };

  if (existingSlotIdx >= 0) {
    inst.keySlots[existingSlotIdx] = nextSlot;
  } else {
    inst.keySlots.push(nextSlot);
  }

  if (params.makePrimary || !inst.activeSlotId) {
    inst.activeSlotId = slotId;
  }
  const anyEnabledKey = inst.keySlots.some((s) => s.enabled && s.hasKey);
  if (anyEnabledKey) {
    if (
      inst.connectionStatus === "missing_key" ||
      (inst.connectionStatus === "error" && (Boolean(trimmedKey) || reactivated))
    ) {
      inst.connectionStatus = "configured";
      inst.lastStatusMessage = trimmedKey
        ? "API key saved encrypted on device."
        : "API key slot enabled.";
    }
  } else if (inst.requiresApiKey) {
    const anyStoredKey = inst.keySlots.some((s) => s.hasKey);
    inst.connectionStatus = anyStoredKey ? "configured" : "missing_key";
    inst.lastStatusMessage = anyStoredKey
      ? `All ${inst.displayName} API key slots are currently disabled.`
      : `Add a ${inst.displayName} API key in a key slot.`;
  }
  inst.updatedAtMs = Date.now();
  list[idx] = inst;
  saveStoredUniversalProviders(uid, list);

  // Auto-heal legacy hardcoded "gemini" defaults when another provider is configured
  // and Gemini itself has no usable key, so users who connected Groq/Kilo are never
  // blocked by an unconfigured Gemini default.
  if (anyEnabledKey && inst.instanceId !== "gemini" && inst.capabilities.chat) {
    const geminiInst = list.find((p) => p.instanceId === "gemini");
    const geminiConfigured = geminiInst ? hasUsableProviderCredential(geminiInst) : false;
    if (!geminiConfigured) {
      const caps = getCapabilityDefaults(uid);
      const capPatch: Partial<CapabilityDefaultsMap> = {};
      (["chat", "reasoning", "vision", "video"] as const).forEach((cap) => {
        if (caps[cap].providerInstanceId === "gemini") {
          capPatch[cap] = {
            providerInstanceId: "auto",
            modelId: "",
            allowFallback: false,
          };
        }
      });
      if (Object.keys(capPatch).length > 0) {
        saveCapabilityDefaults(uid, capPatch);
      }
    }
  }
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

interface ResolvedExecutionSlot {
  slot: ProviderApiKeySlot;
  apiKey: string;
  quotaId: string;
  cooldownUntilMs?: number | null;
}

interface ExecutionSlotResolution {
  readySlots: ResolvedExecutionSlot[];
  authBlockedSlots: ResolvedExecutionSlot[];
  cooldownSlots: ResolvedExecutionSlot[];
  corruptedSlots: Array<{ slotId: string; status: string }>;
  enabledSlotsCount: number;
  disabledKeyedSlotsCount: number;
}

async function resolveExecutionSlotsWithDiagnostics(
  uid: string,
  instance: UniversalProviderInstance
): Promise<ExecutionSlotResolution> {
  const configuredSlots = [...(instance.keySlots || [])];
  const disabledKeyedSlotsCount = configuredSlots.filter(
    (s) => !s.enabled && s.hasKey
  ).length;
  const enabledSlots = configuredSlots.filter((s) => s.enabled);

  enabledSlots.sort((a, b) => {
    if (a.slotId === instance.activeSlotId && b.slotId !== instance.activeSlotId) {
      return -1;
    }
    if (b.slotId === instance.activeSlotId && a.slotId !== instance.activeSlotId) {
      return 1;
    }
    return (a.priority || 99) - (b.priority || 99);
  });

  if (enabledSlots.length === 0 && configuredSlots.length === 0) {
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

  const readySlots: ResolvedExecutionSlot[] = [];
  const authBlockedSlots: ResolvedExecutionSlot[] = [];
  const cooldownSlots: ResolvedExecutionSlot[] = [];
  const corruptedSlots: Array<{ slotId: string; status: string }> = [];

  for (const slot of enabledSlots) {
    const quotaId = buildQuotaIdForUniversalSlot(instance.instanceId, slot.slotId);
    let read = await readUniversalSlotKeyWithStatus(
      uid,
      instance.instanceId,
      slot.slotId
    );
    let apiKey = read.value.trim();

    if (
      !apiKey &&
      (read.status === "corrupted" ||
        read.status === "key_invalidated" ||
        read.status === "decryption_failed")
    ) {
      corruptedSlots.push({ slotId: slot.slotId, status: read.status });
      continue;
    }

    // Defensive legacy mirror fallback for custom/duplicated provider instances when canonical primary has no key
    if (
      !apiKey &&
      instance.requiresApiKey &&
      slot.slotId === (enabledSlots[0]?.slotId || "primary") &&
      instance.instanceId !== instance.providerType &&
      (instance.providerType === "groq" ||
        instance.providerType === "openai" ||
        instance.providerType === "cloudflare" ||
        instance.providerType === "elevenlabs")
    ) {
      const legacyRead = await readUniversalSlotKeyWithStatus(
        uid,
        instance.providerType,
        "primary"
      );
      if (legacyRead.value.trim()) {
        read = legacyRead;
        apiKey = legacyRead.value.trim();
      }
    }

    if (instance.requiresApiKey && !apiKey) continue;

    const q = getQuotaSlotState(uid, quotaId, {
      hasApiKey: !instance.requiresApiKey || Boolean(apiKey),
      enabled: slot.enabled,
    });
    const entry: ResolvedExecutionSlot = {
      slot,
      apiKey,
      quotaId,
      cooldownUntilMs: q.cooldownUntilMs,
    };

    if (q.availability === "cooldown") {
      cooldownSlots.push(entry);
      continue;
    }
    if (q.availability === "auth_required") {
      authBlockedSlots.push(entry);
      continue;
    }
    readySlots.push(entry);
  }

  return {
    readySlots,
    authBlockedSlots,
    cooldownSlots,
    corruptedSlots,
    enabledSlotsCount: enabledSlots.length,
    disabledKeyedSlotsCount,
  };
}

async function resolveOrderedExecutionSlots(
  uid: string,
  instance: UniversalProviderInstance
): Promise<Array<{ slot: ProviderApiKeySlot; apiKey: string; quotaId: string }>> {
  const diag = await resolveExecutionSlotsWithDiagnostics(uid, instance);
  if (diag.readySlots.length > 0) {
    return diag.readySlots;
  }

  if (diag.corruptedSlots.length > 0 && diag.cooldownSlots.length === 0 && diag.authBlockedSlots.length === 0) {
    throw new ProviderRequestError(
      `${instance.displayName} saved API key could not be decrypted by device secure storage (${diag.corruptedSlots[0].status}). Re-enter your API key in Settings > AI Providers & Models.`,
      { errorType: "auth", statusCode: 401 }
    );
  }

  if (diag.cooldownSlots.length > 0 && diag.authBlockedSlots.length === 0) {
    const earliestReset = Math.min(
      ...diag.cooldownSlots.map((c) => c.cooldownUntilMs || Date.now() + 15_000)
    );
    const remainingSec = Math.max(1, Math.ceil((earliestReset - Date.now()) / 1000));
    throw new ProviderRequestError(
      `${instance.displayName} is temporarily rate-limited (~${remainingSec}s cooldown remaining). Wait briefly or switch providers.`,
      { errorType: "quota", statusCode: 429 }
    );
  }

  // If a configured key slot previously recorded auth_required (needsAttention) and no ready slots remain,
  // allow executing against the real provider endpoint so fixed/updated keys recover cleanly instead of
  // falsely claiming the API key is missing.
  if (diag.authBlockedSlots.length > 0) {
    return diag.authBlockedSlots;
  }

  if (diag.enabledSlotsCount === 0 && diag.disabledKeyedSlotsCount > 0) {
    throw new ProviderRequestError(
      `All configured ${instance.displayName} API key slots are currently disabled. Enable a key slot in Settings > AI Providers & Models.`,
      { errorType: "auth", statusCode: 401 }
    );
  }

  if (instance.requiresApiKey) {
    throw new ProviderRequestError(
      `${instance.displayName} API key is missing. Add your API key in Settings > AI Providers & Models.`,
      { errorType: "auth", statusCode: 401 }
    );
  }

  throw new ProviderRequestError(
    `${instance.displayName} has no active slot available right now.`,
    { errorType: "auth", statusCode: 401 }
  );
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
    if (inst.protocol === "gemini_direct" || inst.protocol === "gemini_server") {
      const models = await discoverDirectGeminiModels({
        baseUrl: inst.baseUrl,
        apiKey: key,
        providerInstanceId: inst.instanceId,
        signal: options?.signal,
      });
      const latencyMs = Date.now() - start;
      const chatModels = models.filter((m) => m.capabilities.chat);
      const ok = models.length > 0;
      const msg = ok
        ? `Connected to Google Gemini directly (${chatModels.length} chat / ${models.length} total models).`
        : "Connected to Google Gemini, but no models were returned.";
      if (ok) {
        resetSlotAttention(uid, quotaId);
        recordSlotSuccess(uid, quotaId);
        recordTargetSuccess({
          uid,
          targetId: inst.instanceId,
          label: inst.displayName,
          category: "direct_provider",
          latencyMs,
        });
        updateSlotOutcomeOnInstance(uid, instanceId, slotId, {
          lastStatus: "connected",
          lastTestedAtMs: Date.now(),
          connectionStatus: "connected",
          lastStatusMessage: msg,
          discoveredModels: models,
        });
      } else {
        updateSlotOutcomeOnInstance(uid, instanceId, slotId, {
          lastStatus: "error",
          lastErrorMessage: msg,
          lastTestedAtMs: Date.now(),
          connectionStatus: "error",
          lastStatusMessage: msg,
        });
      }
      return {
        ok,
        latencyMs,
        message: msg,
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
      resetSlotAttention(uid, quotaId);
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
      resetSlotAttention(uid, quotaId);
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

    if (inst.protocol === "elevenlabs_tts") {
      const voices = await discoverElevenLabsVoices({
        baseUrl: inst.baseUrl,
        apiKey: key,
        providerInstanceId: inst.instanceId,
        signal: options?.signal,
      });
      resetSlotAttention(uid, quotaId);
      recordSlotSuccess(uid, quotaId);
      const msg = `Connected to ElevenLabs Speech · ${voices.length} voices loaded.`;
      updateSlotOutcomeOnInstance(uid, instanceId, slotId, {
        lastStatus: "connected",
        lastTestedAtMs: Date.now(),
        connectionStatus: "connected",
        lastStatusMessage: msg,
        discoveredModels: voices,
      });
      return {
        ok: true,
        latencyMs: Date.now() - start,
        message: msg,
        modelsCount: voices.length,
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
      resetSlotAttention(uid, quotaId);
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
    if (inst.providerType === "openrouter" && key && !creditsSummary) {
      const base = (inst.baseUrl || "https://openrouter.ai/api/v1").replace(/\/+$/, "");
      const { signal: authSig, cleanup } = withTimeoutSignal(options?.signal, 12_000);
      try {
        const authRes = await smartProviderFetch({
          url: `${base}/auth/key`,
          method: "GET",
          headers: { Authorization: `Bearer ${key}` },
          useProxy: false,
          signal: authSig,
        }).catch(() => null);
        if (authRes && (authRes.status === 401 || authRes.status === 403)) {
          throw new ProviderRequestError(
            `OpenRouter rejected the saved API key (HTTP ${authRes.status}).`,
            { errorType: "auth", statusCode: authRes.status }
          );
        }
      } finally {
        cleanup();
      }
    }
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
      /\b(401|403)\b|unauthorized|invalid.*api.*key/i.test(cleanMsg);
    const isQuota =
      (err instanceof ProviderRequestError && err.errorType === "quota") ||
      /\b(429|402)\b|quota|rate limit/i.test(cleanMsg);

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

const NON_CHAT_MODEL_PATTERNS: RegExp[] = [
  /^tts-/i,
  /^gpt-4o-mini-tts$/i,
  /^whisper-/i,
  /^dall-e-/i,
  /^gpt-image-/i,
  /^text-embedding-/i,
  /^@cf\/black-forest-labs\/flux-/i,
  /^@cf\/stabilityai\/stable-diffusion/i,
  /^black-forest-labs\/flux/i,
  /^google\/gemini-.*-image/i,
  /^gemini-.*-image/i,
];

function isTextCapabilitySupportedByInstance(
  inst: UniversalProviderInstance,
  capKey: UniversalCapabilityKey,
  capability: "chat" | "reasoning" | "vision" | "document_analysis" | "video"
): boolean {
  if (capability === "document_analysis") {
    return Boolean(inst.capabilities.document_analysis || inst.capabilities.chat);
  }
  if (capKey === "reasoning") {
    return Boolean(inst.capabilities.reasoning || inst.capabilities.chat);
  }
  return Boolean(inst.capabilities[capKey]);
}

function findCuratedOwnerProvider(modelId: string): BuiltInProviderId | null {
  for (const [provId, tpl] of Object.entries(UNIVERSAL_PROVIDER_TEMPLATES) as Array<
    [BuiltInProviderId, (typeof UNIVERSAL_PROVIDER_TEMPLATES)[BuiltInProviderId]]
  >) {
    if (tpl.curatedModels.some((m) => m.id === modelId)) {
      return provId;
    }
  }
  return null;
}

function validateAndResolveTextModel(params: {
  inst: UniversalProviderInstance;
  models: UniversalModelRecord[];
  capKey: UniversalCapabilityKey;
  capability: "chat" | "reasoning" | "vision" | "document_analysis" | "video";
  requestedModelId?: string;
  explicitModelOverride: boolean;
  strictFreeOnly: boolean;
}): string {
  const {
    inst,
    models,
    capKey,
    capability,
    requestedModelId,
    explicitModelOverride,
    strictFreeOnly,
  } = params;

  if (!isTextCapabilitySupportedByInstance(inst, capKey, capability)) {
    throw new ProviderRequestError(
      `${inst.displayName} does not support ${capability.replace("_", " ")}. Select a chat-capable provider such as OpenRouter, Groq, OpenAI, or Gemini.`,
      { errorType: "unsupported", statusCode: 400 }
    );
  }

  let candidate = isAutoModelSelection(requestedModelId)
    ? ""
    : requestedModelId!.trim();
  if (candidate) {
    const matchedRecord = models.find((m) => m.id === candidate);
    if (matchedRecord && matchedRecord.isAvailable === false) {
      if (explicitModelOverride) {
        throw new ProviderRequestError(
          `Model "${candidate}" is currently unavailable on ${inst.displayName}. Refresh models or switch to Auto (Recommended).`,
          { errorType: "model", statusCode: 404 }
        );
      }
      candidate = "";
    }
    const isNonChatModel =
      Boolean(candidate) &&
      (NON_CHAT_MODEL_PATTERNS.some((re) => re.test(candidate)) ||
        (matchedRecord !== undefined &&
          !matchedRecord.capabilities.chat &&
          !matchedRecord.capabilities[capKey] &&
          !(capability === "document_analysis" && matchedRecord.capabilities.document_analysis)));

    if (isNonChatModel) {
      if (explicitModelOverride) {
        throw new ProviderRequestError(
          `Model "${candidate}" is not compatible with ${capability.replace("_", " ")} on ${inst.displayName}. Choose a text chat model.`,
          { errorType: "unsupported", statusCode: 400 }
        );
      }
      candidate = "";
    }
  }

  if (candidate && inst.protocol !== "custom_http" && inst.providerType !== "openai_compatible") {
    const inCatalog = models.some((m) => m.id === candidate);
    if (!inCatalog) {
      const curatedOwner = findCuratedOwnerProvider(candidate);
      const isCrossProviderMismatch =
        (curatedOwner && curatedOwner !== inst.providerType) ||
        (inst.providerType === "openrouter" &&
          !candidate.includes("/") &&
          curatedOwner !== null);

      if (isCrossProviderMismatch) {
        if (explicitModelOverride) {
          throw new ProviderRequestError(
            `Model "${candidate}" belongs to another provider and is not compatible with ${inst.displayName}.`,
            { errorType: "model", statusCode: 400 }
          );
        }
        candidate = "";
      }
    }
  }

  if (!candidate) {
    const selected = selectDefaultModelForCapability(models, capKey, {
      strictFreeOnly,
    });
    candidate = selected?.id || "";
  }

  if (
    strictFreeOnly &&
    inst.providerType === "openrouter" &&
    candidate &&
    !isFreeOpenRouterTextOnlyModel(candidate)
  ) {
    const freePick = selectDefaultModelForCapability(models, capKey, {
      strictFreeOnly: true,
    });
    candidate = freePick?.id || "";
  }

  return candidate;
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
  const rawPrimaryInstanceId = overrideInstanceId || binding.providerInstanceId;
  const strictFreeOnly = Boolean(binding.strictFreeOnly) && !overrideInstanceId;
  const routingPrefs = getRoutingPreferences(uid);
  const isManualProvider = Boolean(overrideInstanceId && !isAutoProviderSelection(overrideInstanceId));

  // Auto mode is completely provider-independent: discover eligible configured
  // providers dynamically and NEVER assume Gemini is configured or first.
  const isAutoProvider =
    isAutoProviderSelection(rawPrimaryInstanceId);

  let targetChain: UniversalProviderInstance[];
  let primaryInst: UniversalProviderInstance;

  if (isAutoProvider) {
    const eligible = resolveEligibleAutoProviders({
      uid,
      instances,
      capability,
      capKey,
      strictFreeOnly,
    });
    if (eligible.length === 0) {
      const capLabel = capability.replace("_", " ");
      throw new ProviderRequestError(
        `No AI provider is configured for ${capLabel}. Add an API key for Groq, Kilo Gateway, OpenRouter, Gemini, or another supported provider in Settings > AI Providers & Models.`,
        { errorType: "auth", statusCode: 401 }
      );
    }
    targetChain =
      binding.allowFallback && routingPrefs.autoFailoverEnabled
        ? eligible
        : [eligible[0]];
    primaryInst = targetChain[0];
  } else {
    const foundPrimary = instances.find((p) => p.instanceId === rawPrimaryInstanceId);
    if (!foundPrimary) {
      throw new ProviderRequestError(
        `Configured provider "${rawPrimaryInstanceId}" was not found. Select a valid provider in Settings > AI Providers & Models.`,
        { errorType: "unsupported", statusCode: 400 }
      );
    }
    primaryInst = foundPrimary;

    // Never silently switch providers when the user manually selected one.
    const shouldBuildFailoverChain =
      !isManualProvider && routingPrefs.autoFailoverEnabled && binding.allowFallback;

    const orderedCandidates = shouldBuildFailoverChain
      ? buildOrderedRoutingCandidates({
          uid,
          instances,
          primaryInstanceId: primaryInst.instanceId,
          prefs: routingPrefs,
          filterEligible: (inst) => {
            if (!isTextCapabilitySupportedByInstance(inst, capKey, capability)) return false;
            if (!hasUsableProviderCredential(inst)) return false;
            if (strictFreeOnly) {
              const freeModels = filterModelsByCapability(
                getMergedModelsForInstance(uid, inst),
                capKey,
                { freeOnly: true }
              );
              return freeModels.length > 0;
            }
            return true;
          },
        })
      : [primaryInst];

    targetChain = orderedCandidates.length > 0 ? orderedCandidates : [primaryInst];
  }

  const trimmedOverrideModel = overrideModelId?.trim() || "";
  const effectiveRequestedModel =
    trimmedOverrideModel ||
    (!overrideInstanceId || overrideInstanceId === binding.providerInstanceId
      ? binding.modelId
      : "");

  const requiredContextTokens = estimateRequiredContextTokens(
    messages,
    systemInstruction
  );

  const executeSingleModelAttempt = async (paramsAttempt: {
    inst: UniversalProviderInstance;
    apiKey: string;
    modelToUse: string;
    execOpts: GenerateResponseOptions;
  }): Promise<{
    reply: string;
    modelId: string;
    rateLimitHeaders?: Record<string, string> | null;
  }> => {
    const { inst, apiKey, modelToUse, execOpts } = paramsAttempt;

    if (inst.protocol === "gemini_direct" || inst.protocol === "gemini_server") {
      const res = await executeDirectGeminiChat({
        baseUrl: inst.baseUrl,
        apiKey,
        modelId: modelToUse,
        messages,
        systemInstruction,
        thinkingLevel:
          thinkingLevel || (capability === "reasoning" ? "HIGH" : "MEDIUM"),
        signal,
        options: execOpts,
      });
      return {
        reply: res.reply,
        modelId: res.modelId || modelToUse,
        rateLimitHeaders: res.rateLimitHeaders,
      };
    }

    if (inst.protocol === "openrouter") {
      return executeOpenRouterChat({
        baseUrl: inst.baseUrl,
        apiKey,
        modelId: modelToUse,
        messages,
        systemInstruction,
        signal,
        options: execOpts,
      });
    }

    if (inst.protocol === "anthropic_messages") {
      return executeAnthropicMessages({
        baseUrl: inst.baseUrl,
        apiKey,
        modelId: modelToUse,
        messages,
        systemInstruction,
        signal,
        options: execOpts,
      });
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
      return { reply: res.reply, modelId: res.modelId };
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
      execOpts.onStreamText?.(text, text);
      return { reply: text, modelId: modelToUse || "custom_http" };
    }

    return executeOpenAICompatibleChat({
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
  };

  const executeOnInstance = async (
    inst: UniversalProviderInstance,
    requestedModelId?: string,
    explicitModelOverride = false
  ): Promise<{ reply: string; modelId: string; slotUsed: string; isAuto: boolean }> => {
    if (!inst.enabled) {
      throw new ProviderRequestError(
        `${inst.displayName} is disabled in Settings.`,
        { errorType: "unsupported", statusCode: 400 }
      );
    }

    if (!isTextCapabilitySupportedByInstance(inst, capKey, capability)) {
      throw new ProviderRequestError(
        `${inst.displayName} does not support ${capability.replace("_", " ")}. Select a chat-capable provider such as OpenRouter, Groq, OpenAI, or Gemini.`,
        { errorType: "unsupported", statusCode: 400 }
      );
    }

    const allowsManualModel =
      isModelSelectableProvider(inst) || inst.protocol === "custom_http";
    const effectiveModelRequest = allowsManualModel ? requestedModelId : "";
    const effectiveExplicitOverride = allowsManualModel && explicitModelOverride;
    const isAutoMode =
      !allowsManualModel ||
      (!effectiveExplicitOverride && isAutoModelSelection(effectiveModelRequest));
    const baseModels = getMergedModelsForInstance(uid, inst);
    const slots = await resolveOrderedExecutionSlots(uid, inst);
    const targetCategory = isGatewayProviderType(inst.providerType)
      ? "gateway"
      : "direct_provider";

    let lastSlotError: Error | null = null;

    for (const { slot, apiKey, quotaId } of slots) {
      const credFp = computeCredentialFingerprint(apiKey, inst.baseUrl);
      const streamGuard = createSafeStreamGuard(onStreamText);

      // Build ordered candidate models for this credential & endpoint
      let candidateModelIds: string[] = [];
      if (inst.protocol === "custom_http") {
        candidateModelIds = [effectiveModelRequest?.trim() || "custom"];
      } else if (!isAutoMode) {
        const validated = validateAndResolveTextModel({
          inst,
          models: baseModels,
          capKey,
          capability,
          requestedModelId: effectiveModelRequest,
          explicitModelOverride: effectiveExplicitOverride,
          strictFreeOnly,
        });
        if (validated) {
          candidateModelIds = [validated];
        }
      } else {
        let catalog = baseModels;
        let ranked = rankAndSelectModelsForRequest({
          uid,
          instance: inst,
          credentialFingerprint: credFp,
          models: catalog,
          capability: capability === "document_analysis" ? "document_analysis" : capKey,
          requiredContextTokens,
          strictFreeOnly,
          allowReasoningChatFallback: capability === "reasoning",
          allowDocumentChatFallback: capability === "document_analysis",
        });

        const cacheStatus = getModelCatalogCacheStatus(uid, inst.instanceId);
        const shouldRefreshCatalog =
          ranked.length === 0 ||
          (cacheStatus.fetchedAtMs !== null && cacheStatus.isStale);

        if (shouldRefreshCatalog) {
          try {
            catalog = await discoverInstanceModels({
              uid,
              instance: inst,
              apiKey,
              signal,
            });
            ranked = rankAndSelectModelsForRequest({
              uid,
              instance: inst,
              credentialFingerprint: credFp,
              models: catalog,
              capability: capability === "document_analysis" ? "document_analysis" : capKey,
              requiredContextTokens,
              strictFreeOnly,
              allowReasoningChatFallback: capability === "reasoning",
              allowDocumentChatFallback: capability === "document_analysis",
            });
          } catch {
            // Keep existing ranked catalog on discovery failure
          }
        }
        candidateModelIds = ranked.map((m) => m.id).slice(0, 6);
      }

      if (candidateModelIds.length === 0) {
        const noModelErr = new ProviderRequestError(
          `No compatible ${capability.replace("_", " ")} model was discovered for ${inst.displayName}. Refresh models in Settings → API Keys.`,
          { errorType: "model", statusCode: 404 }
        );
        lastSlotError = noModelErr;
        continue;
      }

      // Intra-provider model failover with one-time forced catalog refresh on HTTP 404
      let hasRefreshedOn404 = false;
      const attemptedModels = new Set<string>();
      for (let mIdx = 0; mIdx < candidateModelIds.length; mIdx += 1) {
        const modelToUse = candidateModelIds[mIdx];
        if (attemptedModels.has(modelToUse)) continue;
        attemptedModels.add(modelToUse);
        const attemptStart = Date.now();
        const execOpts: GenerateResponseOptions = {
          requiredCapability: capability === "chat" ? "text_chat" : capability,
          preferredModelId: modelToUse || undefined,
          onStreamText: streamGuard.wrappedCallback,
        };

        try {
          const res = await executeSingleModelAttempt({
            inst,
            apiKey,
            modelToUse,
            execOpts,
          });
          const latencyMs = Date.now() - attemptStart;
          const actualModelId = res.modelId || modelToUse;

          recordSlotSuccess(uid, quotaId, res.rateLimitHeaders || undefined);
          recordModelSuccess({
            uid,
            instanceId: inst.instanceId,
            credentialFingerprint: credFp,
            modelId: actualModelId,
            latencyMs,
          });
          recordTargetSuccess({
            uid,
            targetId: inst.instanceId,
            label: inst.displayName,
            category: targetCategory,
            latencyMs,
          });
          recordDiagnosticEvent(uid, {
            targetId: inst.instanceId,
            targetLabel: inst.displayName,
            modelId: actualModelId,
            capability,
            outcome: mIdx > 0 ? "fallback" : "success",
            latencyMs,
            message:
              mIdx > 0
                ? `Switched within ${inst.displayName} to ${actualModelId}.`
                : `Completed via ${inst.displayName} (${actualModelId}).`,
          });
          return {
            reply: res.reply,
            modelId: actualModelId,
            slotUsed: slot.slotId,
            isAuto: isAutoMode,
          };
        } catch (err) {
          if ((err instanceof DOMException || err instanceof Error) && err.name === "AbortError") {
            throw err;
          }
          const classified = classifyRoutingFailure(err);
          const latencyMs = Date.now() - attemptStart;
          const typedErr =
            err instanceof ProviderRequestError
              ? err
              : new ProviderRequestError(classified.message, {
                  errorType:
                    classified.category === "invalid_credentials"
                      ? "auth"
                      : classified.category === "rate_limited"
                        ? "quota"
                        : classified.category === "bad_request"
                          ? "unsupported"
                          : classified.category === "model_unavailable"
                            ? "model"
                            : classified.category === "network" ||
                                classified.category === "timeout"
                              ? "network"
                              : "other",
                  statusCode: classified.statusCode,
                });

          // Mark the specific model's health/cooldown without poisoning healthy sibling models
          if (
            classified.category === "model_unavailable" ||
            classified.category === "rate_limited" ||
            classified.category === "server_error" ||
            classified.category === "timeout"
          ) {
            recordModelFailure({
              uid,
              instanceId: inst.instanceId,
              credentialFingerprint: credFp,
              modelId: modelToUse,
              category: classified.category,
              message: classified.message,
              retryAfterMs: classified.retryAfterMs,
            });
          }

          recordDiagnosticEvent(uid, {
            targetId: inst.instanceId,
            targetLabel: inst.displayName,
            modelId: modelToUse || "auto",
            capability,
            outcome: streamGuard.hasEmittedAnyChunk()
              ? "partial_stream_stop"
              : "error",
            latencyMs,
            statusCode: classified.statusCode,
            errorCategory: classified.category,
            message: streamGuard.hasEmittedAnyChunk()
              ? `Stream interrupted after partial output (${classified.category}). Stopped to prevent duplicate text.`
              : classified.message,
          });

          // Non-duplication guard: NEVER retry or rotate after partial chunks already streamed to UI
          if (streamGuard.hasEmittedAnyChunk()) {
            throw new ProviderRequestError(
              `${classified.message} (Partial reply preserved; retry skipped to prevent duplicate text.)`,
              { errorType: typedErr.errorType, statusCode: typedErr.statusCode }
            );
          }

          lastSlotError = typedErr;

          // HTTP 404 model_unavailable recovery: refresh discovery ONCE and pick another compatible model
          if (
            isAutoMode &&
            classified.category === "model_unavailable" &&
            !hasRefreshedOn404 &&
            inst.protocol !== "custom_http"
          ) {
            hasRefreshedOn404 = true;
            try {
              const refreshed = await discoverInstanceModels({
                uid,
                instance: inst,
                apiKey,
                forceRefresh: true,
                signal,
              });
              const reranked = rankAndSelectModelsForRequest({
                uid,
                instance: inst,
                credentialFingerprint: credFp,
                models: refreshed,
                capability:
                  capability === "document_analysis" ? "document_analysis" : capKey,
                requiredContextTokens,
                strictFreeOnly,
                excludedModelIds: attemptedModels,
                allowReasoningChatFallback: capability === "reasoning",
                allowDocumentChatFallback: capability === "document_analysis",
              });
              const freshIds = reranked.map((m) => m.id).slice(0, 6);
              if (freshIds.length > 0) {
                candidateModelIds.splice(
                  mIdx + 1,
                  candidateModelIds.length - (mIdx + 1),
                  ...freshIds
                );
              }
            } catch {
              // Refresh failure preserves prior cache and proceeds with remaining candidates
            }
          }

          // On model-specific failure within Auto mode, try next compatible model on SAME provider first!
          const hasUnattemptedCandidate = candidateModelIds
            .slice(mIdx + 1)
            .some((id) => !attemptedModels.has(id));
          const canTryNextModelOnSameProvider =
            isAutoMode &&
            hasUnattemptedCandidate &&
            (classified.category === "model_unavailable" ||
              classified.category === "rate_limited" ||
              classified.category === "server_error" ||
              classified.category === "timeout");

          if (canTryNextModelOnSameProvider) {
            continue;
          }

          // Otherwise record slot/target failure and decide whether to rotate API key slot
          if (typedErr.errorType !== "unsupported") {
            recordSlotFailure(uid, quotaId, {
              errorType: typedErr.errorType,
              message: typedErr.message,
              retryAfterHeader: typedErr.retryAfterHeader,
              rateLimitHeaders: typedErr.rateLimitHeaders,
            });
          }
          recordTargetFailure({
            uid,
            targetId: inst.instanceId,
            label: inst.displayName,
            category: targetCategory,
            failure: classified,
            latencyMs,
          });

          if (classified.shouldRotateKey) {
            break; // advance outer slot loop to next API key
          }
          if (
            !isAutoMode &&
            isModelSelectableProvider(inst) &&
            classified.category === "model_unavailable"
          ) {
            throw new ProviderRequestError(
              `Selected gateway model "${modelToUse}" on ${inst.displayName} is currently unavailable. Switch to Auto (Recommended) or pick another available model in Gateway Settings.`,
              { errorType: "model", statusCode: classified.statusCode || 404 }
            );
          }
          throw typedErr;
        }
      }
    }

    throw lastSlotError || new Error(`${inst.displayName} failed.`);
  };

  // targetChain and primaryInst are resolved above (Auto or explicit manual).
  let primaryError: Error | null = null;
  let lastChainError: Error | null = null;

  for (let idx = 0; idx < targetChain.length; idx += 1) {
    const candidate = targetChain[idx];
    const isPrimary = idx === 0 && candidate.instanceId === primaryInst.instanceId;
    const candidateAllowsManual =
      isModelSelectableProvider(candidate) || candidate.protocol === "custom_http";
    const candidateManualModel = candidateAllowsManual
      ? isPrimary
        ? effectiveRequestedModel || candidate.selectedModelId || ""
        : candidate.selectedModelId || ""
      : "";
    const candidateExplicitOverride =
      candidateAllowsManual && !isAutoModelSelection(candidateManualModel);
    try {
      const res = await executeOnInstance(
        candidate,
        candidateManualModel || undefined,
        candidateExplicitOverride
      );
      if (idx > 0) {
        recordDiagnosticEvent(uid, {
          targetId: candidate.instanceId,
          targetLabel: candidate.displayName,
          modelId: res.modelId,
          capability,
          outcome: "fallback",
          latencyMs: 0,
          message: `Automatically routed from ${primaryInst.displayName} to ${candidate.displayName} (${res.modelId}).`,
        });
      }
      recordLastRuntimeSelection(uid, capability, {
        instanceId: candidate.instanceId,
        providerLabel: candidate.displayName,
        modelId: res.modelId,
        isAuto: res.isAuto,
        fallbackUsed: idx > 0,
      });
      return {
        reply: res.reply,
        instanceId: candidate.instanceId,
        providerType: candidate.providerType,
        providerLabel: candidate.displayName,
        modelId: res.modelId,
        slotUsed: res.slotUsed,
        fallbackUsed: idx > 0,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      const errObj = err instanceof Error ? err : new Error(String(err));
      if (!primaryError) primaryError = errObj;
      lastChainError = errObj;

      // Do not fail over after partial output or when failover is explicitly disallowed
      const msg = errObj.message || "";
      if (msg.includes("Partial reply preserved")) {
        throw errObj;
      }
      const classified = classifyRoutingFailure(errObj);
      if (isManualProvider || !routingPrefs.autoFailoverEnabled || !binding.allowFallback) {
        throw errObj;
      }
      if (
        isModelSelectableProvider(candidate) &&
        classified.category === "model_unavailable" &&
        msg.includes("Selected gateway model")
      ) {
        throw errObj;
      }
      if (!classified.shouldFailoverTarget) {
        throw errObj;
      }
      if (strictFreeOnly && (classified.category === "rate_limited" || classified.category === "invalid_credentials" || classified.category === "forbidden")) {
        throw errObj;
      }
    }
  }

  throw primaryError || lastChainError || new Error("No AI provider could complete this request.");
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
  const slots = await resolveOrderedExecutionSlots(params.uid, inst);
  if (slots.length === 0) {
    throw new Error(
      `${inst.displayName} API key is required for embeddings in Settings > AI Providers & Models.`
    );
  }
  const { slot, apiKey, quotaId } = slots[0];
  const allowsManualModel = isModelSelectableProvider(inst);
  const explicitModel = allowsManualModel
    ? !isAutoModelSelection(params.overrideModelId)
      ? params.overrideModelId!.trim()
      : !isAutoModelSelection(capDefaults.embeddings.modelId) &&
          capDefaults.embeddings.providerInstanceId === inst.instanceId
        ? capDefaults.embeddings.modelId.trim()
        : !isAutoModelSelection(inst.selectedModelId)
          ? inst.selectedModelId!.trim()
          : ""
    : "";
  let modelId = explicitModel;
  if (!modelId) {
    const discovered = await discoverInstanceModels({
      uid: params.uid,
      instance: inst,
      apiKey,
      signal: params.signal,
    }).catch(() => getMergedModelsForInstance(params.uid, inst));
    modelId =
      selectDefaultModelForCapability(discovered, "embeddings")?.id || "";
  }
  if (!modelId) {
    throw new ProviderRequestError(
      `No compatible embeddings model was discovered for ${inst.displayName}. Refresh models in Settings.`,
      { errorType: "model", statusCode: 404 }
    );
  }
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
  const allowsManualImageModel =
    isModelSelectableProvider(inst) || inst.protocol === "custom_http";
  const requestedImgModel = allowsManualImageModel
    ? (params.modelId || inst.selectedModelId || "").trim()
    : "";
  if (requestedImgModel && !isAutoModelSelection(requestedImgModel)) {
    const matchedImg = models.find((m) => m.id === requestedImgModel);
    if (matchedImg && matchedImg.isAvailable === false) {
      throw new ProviderRequestError(
        `Image model "${requestedImgModel}" is currently unavailable on ${inst.displayName}. Refresh models or choose Auto (Recommended).`,
        { errorType: "model", statusCode: 404 }
      );
    }
  }
  const modelId =
    (requestedImgModel && !isAutoModelSelection(requestedImgModel)
      ? requestedImgModel
      : "") ||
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
      `"${modelId}" is a text-only free model on OpenRouter and does not generate images. Switch to an image-capable provider or select Auto (Recommended) with an image-capable gateway model.`,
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

      if (inst.providerType === "gemini" || inst.protocol === "gemini_direct") {
        let geminiImageModel = modelId;
        if (!geminiImageModel) {
          const discovered = await discoverInstanceModels({
            uid: params.uid,
            instance: inst,
            apiKey,
            signal: params.signal,
          }).catch(() => models);
          geminiImageModel =
            selectDefaultModelForCapability(discovered, "image_generation")?.id || "";
        }
        const res = await executeDirectGeminiImageGeneration({
          baseUrl: inst.baseUrl,
          apiKey,
          modelId: geminiImageModel,
          prompt: params.prompt,
          aspectRatio: params.aspectRatio,
          referenceImageBase64: params.referenceImage?.base64Data,
          referenceMimeType: params.referenceImage?.mimeType,
          signal: params.signal,
        });
        rawImages = [{ dataUrl: res.dataUrl, mimeType: res.mimeType }];
        usedModelId = res.modelId;
      } else if (inst.providerType === "openrouter" || inst.protocol === "openrouter") {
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
  const { slot, apiKey, quotaId } = slots[0];
  const allowsManualSttModel = isModelSelectableProvider(inst);
  let modelId = (
    (allowsManualSttModel ? params.overrideModelId || capDefaults.stt.modelId : "") ||
    selectDefaultModelForCapability(
      getMergedModelsForInstance(params.uid, inst),
      "stt"
    )?.id ||
    ""
  ).trim();
  if (!modelId) {
    const discovered = await discoverInstanceModels({
      uid: params.uid,
      instance: inst,
      apiKey,
      signal: params.signal,
    }).catch(() => getMergedModelsForInstance(params.uid, inst));
    modelId = selectDefaultModelForCapability(discovered, "stt")?.id || "";
  }
  if (!modelId) {
    throw new ProviderRequestError(
      `No compatible STT model was discovered for ${inst.displayName}. Refresh models in Settings.`,
      { errorType: "model", statusCode: 404 }
    );
  }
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

  let lastErr: Error | null = null;
  for (const { apiKey, quotaId } of slots) {
    try {
      const allowsManualTtsModel =
        isModelSelectableProvider(inst) ||
        inst.protocol === "elevenlabs_tts" ||
        inst.providerType === "elevenlabs";
      let ttsModelId = allowsManualTtsModel ? (params.modelId || "").trim() : "";
      if (
        !ttsModelId &&
        inst.protocol !== "elevenlabs_tts" &&
        inst.providerType !== "elevenlabs"
      ) {
        const merged = getMergedModelsForInstance(params.uid, inst);
        ttsModelId = selectDefaultModelForCapability(merged, "tts")?.id || "";
        if (!ttsModelId) {
          const discovered = await discoverInstanceModels({
            uid: params.uid,
            instance: inst,
            apiKey,
            signal: params.signal,
          }).catch(() => merged);
          ttsModelId =
            selectDefaultModelForCapability(discovered, "tts")?.id || "";
        }
      }
      let ttsVoiceId = (params.voice || params.modelId || "").trim();
      if (
        !ttsVoiceId &&
        (inst.protocol === "elevenlabs_tts" || inst.providerType === "elevenlabs")
      ) {
        const merged = getMergedModelsForInstance(params.uid, inst);
        ttsVoiceId = selectDefaultModelForCapability(merged, "tts")?.id || "";
        if (!ttsVoiceId) {
          const discovered = await discoverInstanceModels({
            uid: params.uid,
            instance: inst,
            apiKey,
            signal: params.signal,
          }).catch(() => merged);
          ttsVoiceId =
            selectDefaultModelForCapability(discovered, "tts")?.id || "";
        }
      }
      const out =
        inst.protocol === "elevenlabs_tts" || inst.providerType === "elevenlabs"
          ? await synthesizeElevenLabsTts({
              baseUrl: inst.baseUrl,
              apiKey,
              voiceId: ttsVoiceId,
              text: params.text,
              speed: params.speed,
              signal: params.signal,
            })
          : await synthesizeOpenAICompatibleTts({
              baseUrl: inst.baseUrl,
              apiKey,
              providerName: inst.displayName,
              modelId: ttsModelId,
              voice: params.voice,
              text: params.text,
              speed: params.speed,
              signal: params.signal,
            });
      recordSlotSuccess(params.uid, quotaId);
      return out;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      const typed =
        err instanceof ProviderRequestError
          ? err
          : new ProviderRequestError(
              err instanceof Error ? sanitizeSecretString(err.message) : "TTS failed.",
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
  throw lastErr || new Error(`${inst.displayName} TTS failed.`);
}


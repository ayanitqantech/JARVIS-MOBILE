import type {
  AssistantSettings,
  ChatAttachment,
  ChatMessage,
  GeneratedMediaItem,
  ImageProviderId,
  ImageQualityTier,
  ProviderId,
  PublicProviderView,
  RequestCapability,
} from "../types/jarvis";
import { executeNeuralRequest } from "./neural/neuralController";
import { invalidateProviderModelCache } from "./providers/modelCache";
import {
  getProviderImplementation,
  PROVIDER_CATALOG,
  PROVIDER_IDS,
} from "./providers/providerRegistry";
import { validateCustomEndpoint } from "./providers/systemPromptBuilder";
import {
  ensureUniversalProvidersInitialized,
  removeProviderKeySlot,
  saveProviderKeySlot,
  syncLegacyActiveProviderToUniversal,
} from "./providers/universalProviderService";
import { recordSlotFailure, recordSlotSuccess, resetSlotAttention } from "./quotaManager";
import {
  getLocalActiveProvider,
  getLocalApiKey,
  getLocalProviderPrefs,
  getStorageMode,
  maskApiKey,
  readUniversalSlotKeyWithStatus,
  removeLocalApiKey,
  sanitizeSecretString,
  setLocalActiveProvider,
  setLocalApiKey,
  setLocalProviderPrefs,
} from "./secureKeyStorage";
import { updateUserProfileSettings } from "./userDataRepository";

export interface ProviderStatePayload {
  activeProvider: ProviderId;
  providers: PublicProviderView[];
}

export interface ChatCompletionResult {
  reply: string;
  providerId: string;
  modelId?: string;
  capability?: RequestCapability;
  memoriesUsed?: number;
  fallbackUsed?: boolean;
  slotUsed?: string;
  generatedMedia?: GeneratedMediaItem;
  generatedMediaList?: GeneratedMediaItem[];
}

interface ProviderRuntimeStatus {
  connectionStatus: "connected" | "configured" | "missing_key" | "error";
  lastStatusMessage: string;
}

const runtimeStatusMap = new Map<string, ProviderRuntimeStatus>();

function statusKey(uid: string, providerId: ProviderId): string {
  return `${uid}:${providerId}`;
}

export function sanitizeDiagnosticMessage(raw: string): string {
  return sanitizeSecretString(raw);
}

export function resolveActiveProvider(
  uid: string,
  fallbackProvider?: ProviderId
): ProviderId | null {
  const localProvider = getLocalActiveProvider(uid);
  if (localProvider && PROVIDER_IDS.includes(localProvider)) {
    return localProvider;
  }
  if (fallbackProvider && PROVIDER_IDS.includes(fallbackProvider)) {
    return fallbackProvider;
  }
  return null;
}

async function buildPublicProviders(
  uid: string
): Promise<PublicProviderView[]> {
  const storageMode = getStorageMode();

  return await Promise.all(
    PROVIDER_IDS.map(async (id) => {
      const meta = PROVIDER_CATALOG[id];
      if (id === "gemini") {
        const cached = runtimeStatusMap.get(statusKey(uid, id));
        return {
          providerId: id,
          name: meta.name,
          hasApiKey: true,
          keySource: "server_env",
          storageMode: "server_managed",
          maskedKey: "Server-Managed",
          customEndpoint: "",
          supportsCustomEndpoint: false,
          connectionStatus:
            cached?.connectionStatus === "missing_key"
              ? "error"
              : cached?.connectionStatus || "connected",
          lastStatusMessage:
            cached?.lastStatusMessage ||
            "Handled on server via Google Gemini API.",
        };
      }

      const apiKey = (
        await readUniversalSlotKeyWithStatus(uid, id, "primary")
      ).value;
      const prefs = getLocalProviderPrefs(uid, id);
      const hasApiKey = Boolean(apiKey.trim());
      const customEndpoint = meta.supportsCustomEndpoint
        ? prefs.customEndpoint || ""
        : "";

      const cached = runtimeStatusMap.get(statusKey(uid, id));
      let connectionStatus: PublicProviderView["connectionStatus"];
      let lastStatusMessage: string;

      if (!hasApiKey) {
        connectionStatus = "missing_key";
        lastStatusMessage =
          cached?.connectionStatus === "missing_key"
            ? cached.lastStatusMessage
            : `Add your own ${meta.name} API key to enable direct requests.`;
      } else if (cached && cached.connectionStatus !== "missing_key") {
        connectionStatus = cached.connectionStatus;
        lastStatusMessage = cached.lastStatusMessage;
      } else {
        connectionStatus = "configured";
        lastStatusMessage =
          storageMode === "ios_keychain"
            ? "Encrypted locally with Apple Keychain."
            : storageMode === "android_keystore"
              ? "Encrypted locally with Android Keystore."
              : "Stored in browser session memory.";
      }

      return {
        providerId: id,
        name: meta.name,
        hasApiKey,
        keySource: hasApiKey
          ? storageMode === "android_keystore" || storageMode === "ios_keychain"
            ? "local_keystore"
            : "session_memory"
          : "none",
        storageMode,
        maskedKey: maskApiKey(apiKey),
        customEndpoint,
        supportsCustomEndpoint: meta.supportsCustomEndpoint,
        connectionStatus,
        lastStatusMessage,
      };
    })
  );
}

export async function fetchProvidersState(
  uid: string,
  fallbackActiveProvider?: ProviderId
): Promise<ProviderStatePayload> {
  const resolved = resolveActiveProvider(uid, fallbackActiveProvider);
  if (!resolved) {
    throw new Error(
      "No active AI provider is selected. Choose a provider in Settings > AI Chat APIs."
    );
  }
  return {
    activeProvider: resolved,
    providers: await buildPublicProviders(uid),
  };
}

export async function selectActiveProvider(
  uid: string,
  providerId: ProviderId
): Promise<ProviderStatePayload> {
  if (!PROVIDER_IDS.includes(providerId)) {
    throw new Error(`Unsupported AI provider: ${String(providerId)}`);
  }

  // Persist locally immediately as single source of truth & mirror into Universal chat binding
  setLocalActiveProvider(uid, providerId);
  syncLegacyActiveProviderToUniversal(uid, providerId);

  // Sync preference to user's Firestore profile without blocking or reverting local selection if offline
  const syncPromise = updateUserProfileSettings(uid, {
    activeProvider: providerId,
  }).catch((err) => {
    console.warn(
      "Failed to sync activeProvider to Firestore profile; keeping local selection:",
      err instanceof Error ? sanitizeSecretString(err.message) : "unknown"
    );
  });

  await Promise.race([
    syncPromise,
    new Promise<void>((resolve) => globalThis.setTimeout(resolve, 1200)),
  ]);

  return {
    activeProvider: providerId,
    providers: await buildPublicProviders(uid),
  };
}

export async function configureProvider(params: {
  uid: string;
  providerId: ProviderId;
  activeProvider: ProviderId;
  apiKey?: string;
  customEndpoint?: string;
  setActive?: boolean;
}): Promise<{
  ok: boolean;
  message: string;
  activeProvider: ProviderId;
  providers: PublicProviderView[];
}> {
  const { uid, providerId } = params;
  if (providerId === "gemini") {
    const resolvedActive =
      resolveActiveProvider(uid, params.activeProvider) ?? params.activeProvider;
    const nextActive = params.setActive
      ? (await selectActiveProvider(uid, providerId)).activeProvider
      : resolvedActive;
    return {
      ok: true,
      message: "Google Gemini is managed on the server.",
      activeProvider: nextActive,
      providers: await buildPublicProviders(uid),
    };
  }
  const meta = PROVIDER_CATALOG[providerId];
  const provider = getProviderImplementation(providerId);
  const existingPrefs = getLocalProviderPrefs(uid, providerId);

  let nextEndpoint = existingPrefs.customEndpoint || "";
  if (typeof params.customEndpoint === "string") {
    nextEndpoint = meta.supportsCustomEndpoint
      ? validateCustomEndpoint(params.customEndpoint) || ""
      : "";
  }

  const incomingKey =
    typeof params.apiKey === "string" ? params.apiKey.trim() : "";

  if (incomingKey) {
    invalidateProviderModelCache(uid, providerId);
    const validationResult = await provider.validateApiKey({
      providerId,
      apiKey: incomingKey,
      customEndpoint: nextEndpoint || undefined,
      thinkingLevel: "MEDIUM",
      cacheScope: uid,
    });

    if (!validationResult.ok) {
      throw new Error(
        `Key validation failed; existing configuration preserved. ${sanitizeDiagnosticMessage(
          validationResult.message
        )}`
      );
    }

    await setLocalApiKey(uid, providerId, incomingKey);
    await ensureUniversalProvidersInitialized(uid);
    await saveProviderKeySlot(uid, providerId, {
      slotId: "primary",
      label: "Primary Key",
      apiKey: incomingKey,
      makePrimary: true,
    });
    resetSlotAttention(uid, providerId);
    recordSlotSuccess(uid, providerId);
    setLocalProviderPrefs(uid, providerId, {
      customEndpoint: nextEndpoint || undefined,
    });
    runtimeStatusMap.set(statusKey(uid, providerId), {
      connectionStatus: "connected",
      lastStatusMessage: validationResult.message,
    });

    const currentActive =
      resolveActiveProvider(uid, params.activeProvider) ?? params.activeProvider;
    const nextActive = params.setActive
      ? (await selectActiveProvider(uid, providerId)).activeProvider
      : currentActive;

    return {
      ok: true,
      message: `${meta.name} API key validated and encrypted locally.`,
      activeProvider: nextActive,
      providers: await buildPublicProviders(uid),
    };
  }

  if (nextEndpoint !== (existingPrefs.customEndpoint || "")) {
    invalidateProviderModelCache(uid, providerId);
  }

  setLocalProviderPrefs(uid, providerId, {
    customEndpoint: nextEndpoint || undefined,
  });

  const existingKey = await getLocalApiKey(uid, providerId);
  if (existingKey.trim()) {
    runtimeStatusMap.set(statusKey(uid, providerId), {
      connectionStatus: "configured",
      lastStatusMessage: `${meta.name} configuration saved locally.`,
    });
  }

  const currentActive =
    resolveActiveProvider(uid, params.activeProvider) ?? params.activeProvider;
  const nextActive = params.setActive
    ? (await selectActiveProvider(uid, providerId)).activeProvider
    : currentActive;

  return {
    ok: true,
    message: `${meta.name} settings saved locally.`,
    activeProvider: nextActive,
    providers: await buildPublicProviders(uid),
  };
}

export async function testProvider(
  uid: string,
  providerId: ProviderId,
  activeProvider: ProviderId
): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
  activeProvider: ProviderId;
  providers: PublicProviderView[];
}> {
  const provider = getProviderImplementation(providerId);
  const apiKey =
    providerId === "gemini"
      ? ""
      : (await readUniversalSlotKeyWithStatus(uid, providerId, "primary")).value;
  const prefs = getLocalProviderPrefs(uid, providerId);

  const result = await provider.testConnection({
    providerId,
    apiKey,
    customEndpoint: PROVIDER_CATALOG[providerId].supportsCustomEndpoint
      ? prefs.customEndpoint || undefined
      : undefined,
    thinkingLevel: "MEDIUM",
    cacheScope: uid,
  });

  const cleanMessage = sanitizeDiagnosticMessage(result.message);
  if (result.ok) {
    resetSlotAttention(uid, providerId);
    recordSlotSuccess(uid, providerId);
  } else if (result.status !== "missing_key") {
    recordSlotFailure(uid, providerId, {
      errorType: cleanMessage.toLowerCase().includes("429")
        ? "quota"
        : cleanMessage.toLowerCase().includes("key") || cleanMessage.includes("401")
          ? "auth"
          : "other",
      message: cleanMessage,
    });
  }

  runtimeStatusMap.set(statusKey(uid, providerId), {
    connectionStatus: result.ok
      ? "connected"
      : result.status === "missing_key"
        ? "missing_key"
        : "error",
    lastStatusMessage: cleanMessage,
  });

  const resolvedActive =
    resolveActiveProvider(uid, activeProvider) ?? activeProvider;

  return {
    ok: result.ok,
    latencyMs: result.latencyMs,
    message: cleanMessage,
    activeProvider: resolvedActive,
    providers: await buildPublicProviders(uid),
  };
}

export async function deleteProviderKey(
  uid: string,
  providerId: ProviderId,
  activeProvider: ProviderId
): Promise<ProviderStatePayload> {
  await removeLocalApiKey(uid, providerId);
  await removeProviderKeySlot(uid, providerId, "primary").catch(() => undefined);
  invalidateProviderModelCache(uid, providerId);
  resetSlotAttention(uid, providerId);
  runtimeStatusMap.set(statusKey(uid, providerId), {
    connectionStatus: "missing_key",
    lastStatusMessage: "API key deleted from device.",
  });

  const resolvedActive =
    resolveActiveProvider(uid, activeProvider) ?? activeProvider;

  return {
    activeProvider: resolvedActive,
    providers: await buildPublicProviders(uid),
  };
}

export async function requestChatCompletion(params: {
  uid: string;
  threadId?: string;
  messages: ChatMessage[];
  settings: AssistantSettings;
  pendingAttachments?: ChatAttachment[];
  allowImplicitImageGen?: boolean;
  explicitImageGen?: boolean;
  aspectRatio?: "1:1" | "3:4" | "4:3" | "9:16" | "16:9";
  imageProviderId?: ImageProviderId;
  imageInstanceId?: string;
  imageModelId?: string;
  imageQuality?: ImageQualityTier;
  numberOfImages?: number;
  reasoningMode?: boolean;
  overrideProviderInstanceId?: string;
  overrideModelId?: string;
  voiceMode?: boolean;
  signal?: AbortSignal;
  onStreamText?: (accumulatedText: string, deltaText: string) => void;
}): Promise<ChatCompletionResult> {
  const res = await executeNeuralRequest({
    uid: params.uid,
    threadId: params.threadId,
    messages: params.messages,
    settings: params.settings,
    pendingAttachments: params.pendingAttachments,
    allowImplicitImageGen: params.allowImplicitImageGen,
    explicitImageGen: params.explicitImageGen,
    aspectRatio: params.aspectRatio,
    imageProviderId: params.imageProviderId,
    imageInstanceId: params.imageInstanceId,
    imageModelId: params.imageModelId,
    imageQuality: params.imageQuality,
    numberOfImages: params.numberOfImages,
    reasoningMode: params.reasoningMode,
    overrideProviderInstanceId: params.overrideProviderInstanceId,
    overrideModelId: params.overrideModelId,
    voiceMode: params.voiceMode,
    signal: params.signal,
    onStreamText: params.onStreamText,
  });

  return {
    reply: res.reply,
    providerId: res.providerId,
    modelId: res.modelId,
    capability: res.requiredCapability,
    memoriesUsed: res.disclosure.memoriesInjected,
    fallbackUsed: res.fallbackUsed,
    slotUsed: res.slotUsed,
    generatedMedia: res.generatedMedia,
    generatedMediaList: res.generatedMediaList,
  };
}

import type {
  AssistantSettings,
  ChatMessage,
  ProviderId,
  PublicProviderView,
} from "../types/jarvis";
import { invalidateProviderModelCache } from "./providers/modelCache";
import {
  getProviderImplementation,
  PROVIDER_CATALOG,
  PROVIDER_IDS,
} from "./providers/providerRegistry";
import {
  buildJarvisSystemInstruction,
  validateCustomEndpoint,
} from "./providers/systemPromptBuilder";
import {
  getLocalActiveProvider,
  getLocalApiKey,
  getLocalProviderPrefs,
  getStorageMode,
  maskApiKey,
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
  providerId: ProviderId;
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
      const apiKey = await getLocalApiKey(uid, id);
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
          storageMode === "android_keystore"
            ? "Encrypted locally with Android Keystore."
            : "Stored in browser session memory.";
      }

      return {
        providerId: id,
        name: meta.name,
        hasApiKey,
        keySource: hasApiKey
          ? storageMode === "android_keystore"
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
      "No active AI provider is selected. Choose a provider in Settings > AI Provider."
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

  // Persist locally immediately as single source of truth
  setLocalActiveProvider(uid, providerId);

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
  const apiKey = await getLocalApiKey(uid, providerId);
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
  invalidateProviderModelCache(uid, providerId);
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
  messages: ChatMessage[];
  settings: AssistantSettings;
  voiceMode?: boolean;
  signal?: AbortSignal;
}): Promise<ChatCompletionResult> {
  const providerId = resolveActiveProvider(
    params.uid,
    params.settings.activeProvider
  );
  if (!providerId) {
    throw new Error(
      "No active AI provider is selected. Choose a provider in Settings > AI Provider."
    );
  }

  const meta = PROVIDER_CATALOG[providerId];
  const provider = getProviderImplementation(providerId);

  const apiKey = (await getLocalApiKey(params.uid, providerId)).trim();
  if (!apiKey) {
    throw new Error(
      `${meta.name} API key is missing. Add your own key in Settings > AI Provider.`
    );
  }

  const maxFragments = Math.min(
    Math.max(Number(params.settings.maxMemoryFragments) || 12, 2),
    24
  );

  const sanitizedMessages = params.messages
    .filter((m) => !m.error && typeof m.content === "string" && m.content.trim())
    .slice(-maxFragments)
    .map((m) => ({
      role: m.role,
      content: m.content.slice(0, 8000),
    }));

  if (sanitizedMessages.length === 0) {
    throw new Error("Message content cannot be empty.");
  }

  const prefs = getLocalProviderPrefs(params.uid, providerId);

  const systemInstruction = buildJarvisSystemInstruction({
    userName: params.settings.userName || "User",
    language: params.settings.language,
    customInstructions: params.settings.personalization || "",
    voiceMode: Boolean(params.voiceMode),
  });

  const result = await provider.generateResponse(
    sanitizedMessages,
    systemInstruction,
    {
      providerId,
      apiKey,
      customEndpoint: meta.supportsCustomEndpoint
        ? prefs.customEndpoint || undefined
        : undefined,
      thinkingLevel: "MEDIUM",
      cacheScope: params.uid,
    },
    params.signal
  );

  const reply = result.reply.trim();
  if (!reply) {
    throw new Error(
      `${meta.name} returned an empty response. Please retry.`
    );
  }

  return {
    reply,
    providerId: result.providerId,
  };
}

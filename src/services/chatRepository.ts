import type {
  AssistantSettings,
  ChatMessage,
  ProviderId,
  PublicProviderView,
} from "../types/jarvis";
import {
  getProviderImplementation,
  PROVIDER_CATALOG,
  PROVIDER_IDS,
  resolveModelForProvider,
} from "./providers/providerRegistry";
import {
  buildJarvisSystemInstruction,
  validateCustomEndpoint,
} from "./providers/systemPromptBuilder";
import {
  getLocalApiKey,
  getLocalProviderPrefs,
  getStorageMode,
  maskApiKey,
  removeLocalApiKey,
  sanitizeSecretString,
  setLocalApiKey,
  setLocalProviderPrefs,
} from "./secureKeyStorage";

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
      const selectedModel = resolveModelForProvider(id, prefs.model);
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
        selectedModel,
        supportedModels: meta.supportedModels,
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
  activeProvider: ProviderId
): Promise<ProviderStatePayload> {
  return {
    activeProvider,
    providers: await buildPublicProviders(uid),
  };
}

export async function selectActiveProvider(
  uid: string,
  providerId: ProviderId
): Promise<ProviderStatePayload> {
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
  model?: string;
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

  const nextModel = resolveModelForProvider(
    providerId,
    params.model ?? existingPrefs.model
  );

  let nextEndpoint = existingPrefs.customEndpoint || "";
  if (typeof params.customEndpoint === "string") {
    nextEndpoint = meta.supportsCustomEndpoint
      ? validateCustomEndpoint(params.customEndpoint) || ""
      : "";
  }

  const incomingKey =
    typeof params.apiKey === "string" ? params.apiKey.trim() : "";

  if (incomingKey) {
    const testResult = await provider.testConnection({
      providerId,
      apiKey: incomingKey,
      model: nextModel,
      customEndpoint: nextEndpoint || undefined,
      thinkingLevel: "MEDIUM",
      fallbackEnabled: true,
    });

    if (!testResult.ok) {
      throw new Error(
        `Key validation failed; existing configuration preserved. ${sanitizeDiagnosticMessage(
          testResult.message
        )}`
      );
    }

    await setLocalApiKey(uid, providerId, incomingKey);
    setLocalProviderPrefs(uid, providerId, {
      model: nextModel,
      customEndpoint: nextEndpoint || undefined,
    });
    runtimeStatusMap.set(statusKey(uid, providerId), {
      connectionStatus: "connected",
      lastStatusMessage: testResult.message,
    });

    const nextActive = params.setActive ? providerId : params.activeProvider;
    return {
      ok: true,
      message: `${meta.name} API key validated and encrypted locally.`,
      activeProvider: nextActive,
      providers: await buildPublicProviders(uid),
    };
  }

  setLocalProviderPrefs(uid, providerId, {
    model: nextModel,
    customEndpoint: nextEndpoint || undefined,
  });

  const existingKey = await getLocalApiKey(uid, providerId);
  if (existingKey.trim()) {
    runtimeStatusMap.set(statusKey(uid, providerId), {
      connectionStatus: "configured",
      lastStatusMessage: `Model set to ${nextModel}.`,
    });
  }

  const nextActive = params.setActive ? providerId : params.activeProvider;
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
  const selectedModel = resolveModelForProvider(providerId, prefs.model);

  const result = await provider.testConnection({
    providerId,
    apiKey,
    model: selectedModel,
    customEndpoint: PROVIDER_CATALOG[providerId].supportsCustomEndpoint
      ? prefs.customEndpoint || undefined
      : undefined,
    thinkingLevel: "MEDIUM",
    fallbackEnabled: false,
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

  return {
    ok: result.ok,
    latencyMs: result.latencyMs,
    message: cleanMessage,
    activeProvider,
    providers: await buildPublicProviders(uid),
  };
}

export async function deleteProviderKey(
  uid: string,
  providerId: ProviderId,
  activeProvider: ProviderId
): Promise<ProviderStatePayload> {
  await removeLocalApiKey(uid, providerId);
  runtimeStatusMap.set(statusKey(uid, providerId), {
    connectionStatus: "missing_key",
    lastStatusMessage: "API key deleted from device.",
  });

  return {
    activeProvider,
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
  const providerId = params.settings.activeProvider;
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
  const selectedModel = resolveModelForProvider(providerId, prefs.model);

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
      model: selectedModel,
      customEndpoint: meta.supportsCustomEndpoint
        ? prefs.customEndpoint || undefined
        : undefined,
      thinkingLevel: "MEDIUM",
      fallbackEnabled: true,
    },
    params.signal
  );

  const reply = result.reply.trim();
  if (!reply) {
    throw new Error("AI provider returned an empty response. Please retry.");
  }

  return {
    reply,
    providerId: result.providerId,
  };
}

import { GeminiProvider } from "./geminiProvider.ts";
import { GroqProvider } from "./groqProvider.ts";
import { OpenAIProvider } from "./openaiProvider.ts";
import { validateCustomEndpoint } from "./systemPromptBuilder.ts";
import type {
  AIProvider,
  ConnectionTestResult,
  ProviderConfiguration,
  ProviderId,
} from "./types.ts";

export interface PublicProviderView {
  providerId: ProviderId;
  name: string;
  hasApiKey: boolean;
  keySource: "environment" | "user_session" | "none";
  maskedKey: string;
  customEndpoint: string;
  connectionStatus: "connected" | "configured" | "missing_key" | "error";
  lastStatusMessage: string;
}

interface UserProviderRecord {
  apiKey: string;
  keySource: "environment" | "user_session" | "none";
  customEndpoint: string;
  connectionStatus: "connected" | "configured" | "missing_key" | "error";
  lastStatusMessage: string;
}

interface UserVault {
  activeProvider: ProviderId;
  providers: Record<ProviderId, UserProviderRecord>;
}

const PROVIDER_METADATA: Record<
  ProviderId,
  { name: string; defaultModel: string }
> = {
  gemini: {
    name: "Google Gemini",
    defaultModel: process.env.GEMINI_MODEL?.trim() || "gemini-3.1-flash-lite",
  },
  groq: {
    name: "Groq",
    defaultModel: process.env.GROQ_MODEL?.trim() || "llama-3.3-70b-versatile",
  },
  openai: {
    name: "OpenAI",
    defaultModel: process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini",
  },
};

const providers: Record<ProviderId, AIProvider> = {
  gemini: new GeminiProvider(),
  groq: new GroqProvider(),
  openai: new OpenAIProvider(),
};

function envKey(name: string, placeholder: string): string {
  const val = process.env[name]?.trim() || "";
  if (!val || val === placeholder) return "";
  return val;
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

const userVaults = new Map<string, UserVault>();

function getOrCreateUserVault(uid: string): UserVault {
  const existing = userVaults.get(uid);
  if (existing) return existing;

  const initialGeminiKey = envKey("GEMINI_API_KEY", "MY_GEMINI_API_KEY");
  const initialGroqKey = envKey("GROQ_API_KEY", "");
  const initialOpenAIKey = envKey("OPENAI_API_KEY", "");

  const defaultActive: ProviderId = initialGroqKey
    ? "groq"
    : initialGeminiKey
      ? "gemini"
      : initialOpenAIKey
        ? "openai"
        : "gemini";

  const vault: UserVault = {
    activeProvider: defaultActive,
    providers: {
      gemini: {
        apiKey: initialGeminiKey,
        keySource: initialGeminiKey ? "environment" : "none",
        customEndpoint: "",
        connectionStatus: initialGeminiKey ? "configured" : "missing_key",
        lastStatusMessage: initialGeminiKey
          ? "Configured."
          : "Add a Google Gemini API key to enable.",
      },
      groq: {
        apiKey: initialGroqKey,
        keySource: initialGroqKey ? "environment" : "none",
        customEndpoint: "",
        connectionStatus: initialGroqKey ? "configured" : "missing_key",
        lastStatusMessage: initialGroqKey
          ? "Configured."
          : "Add a Groq API key to enable.",
      },
      openai: {
        apiKey: initialOpenAIKey,
        keySource: initialOpenAIKey ? "environment" : "none",
        customEndpoint: "",
        connectionStatus: initialOpenAIKey ? "configured" : "missing_key",
        lastStatusMessage: initialOpenAIKey
          ? "Configured."
          : "Add an OpenAI API key to enable.",
      },
    },
  };

  userVaults.set(uid, vault);
  return vault;
}

export function getProviderImplementation(id: ProviderId): AIProvider {
  return providers[id];
}

export function getActiveProviderIdForUser(uid: string): ProviderId {
  return getOrCreateUserVault(uid).activeProvider;
}

export function setActiveProviderIdForUser(uid: string, id: ProviderId): void {
  const vault = getOrCreateUserVault(uid);
  vault.activeProvider = id;
}

export function getProviderConfigurationForUser(
  uid: string,
  id: ProviderId
): ProviderConfiguration {
  const vault = getOrCreateUserVault(uid);
  const record = vault.providers[id];
  return {
    providerId: id,
    apiKey: record.apiKey,
    model: PROVIDER_METADATA[id].defaultModel,
    customEndpoint: record.customEndpoint || undefined,
    thinkingLevel: "MEDIUM",
    fallbackEnabled: true,
  };
}

export function listPublicProvidersForUser(uid: string): {
  activeProvider: ProviderId;
  providers: PublicProviderView[];
} {
  const vault = getOrCreateUserVault(uid);
  const ids: ProviderId[] = ["groq", "openai", "gemini"];
  return {
    activeProvider: vault.activeProvider,
    providers: ids.map((id) => {
      const meta = PROVIDER_METADATA[id];
      const rec = vault.providers[id];
      return {
        providerId: id,
        name: meta.name,
        hasApiKey: Boolean(rec.apiKey),
        keySource: rec.keySource,
        maskedKey: maskApiKey(rec.apiKey),
        customEndpoint: rec.customEndpoint,
        connectionStatus: rec.connectionStatus,
        lastStatusMessage: rec.lastStatusMessage,
      };
    }),
  };
}

export async function updateProviderConfigurationForUser(params: {
  uid: string;
  providerId: ProviderId;
  apiKey?: string;
  customEndpoint?: string;
  setActive?: boolean;
}): Promise<{
  ok: boolean;
  message: string;
  testResult?: ConnectionTestResult;
}> {
  const vault = getOrCreateUserVault(params.uid);
  const record = vault.providers[params.providerId];
  const meta = PROVIDER_METADATA[params.providerId];

  let nextEndpoint = record.customEndpoint;
  if (typeof params.customEndpoint === "string") {
    nextEndpoint = validateCustomEndpoint(params.customEndpoint) || "";
  }

  const incomingKey =
    typeof params.apiKey === "string" ? params.apiKey.trim() : undefined;

  if (incomingKey) {
    const candidateConfig: ProviderConfiguration = {
      providerId: params.providerId,
      apiKey: incomingKey,
      model: meta.defaultModel,
      customEndpoint: nextEndpoint || undefined,
      thinkingLevel: "MEDIUM",
      fallbackEnabled: true,
    };

    const test = await providers[params.providerId].testConnection(
      candidateConfig
    );
    if (!test.ok) {
      return {
        ok: false,
        message: `Key validation failed; existing configuration preserved. ${test.message}`,
        testResult: test,
      };
    }

    record.apiKey = incomingKey;
    record.keySource = "user_session";
    record.customEndpoint = nextEndpoint;
    record.connectionStatus = "connected";
    record.lastStatusMessage = test.message;
    if (params.setActive) {
      vault.activeProvider = params.providerId;
    }

    return {
      ok: true,
      message: `${meta.name} API key validated and saved.`,
      testResult: test,
    };
  }

  record.customEndpoint = nextEndpoint;
  if (params.setActive) {
    vault.activeProvider = params.providerId;
  }

  return {
    ok: true,
    message: `${meta.name} configuration updated.`,
  };
}

export function removeProviderKeyForUser(
  uid: string,
  providerId: ProviderId
): void {
  const vault = getOrCreateUserVault(uid);
  const record = vault.providers[providerId];
  record.apiKey = "";
  record.keySource = "none";
  record.connectionStatus = "missing_key";
  record.lastStatusMessage = "API key removed.";
}

export async function testProviderConnectionForUser(
  uid: string,
  providerId: ProviderId
): Promise<ConnectionTestResult> {
  const vault = getOrCreateUserVault(uid);
  const record = vault.providers[providerId];
  const result = await providers[providerId].testConnection({
    providerId,
    apiKey: record.apiKey,
    model: PROVIDER_METADATA[providerId].defaultModel,
    customEndpoint: record.customEndpoint || undefined,
    thinkingLevel: "MEDIUM",
    fallbackEnabled: false,
  });

  record.connectionStatus = result.ok
    ? "connected"
    : result.status === "missing_key"
      ? "missing_key"
      : "error";
  record.lastStatusMessage = result.message;

  return result;
}

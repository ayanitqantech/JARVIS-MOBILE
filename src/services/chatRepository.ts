import { resolveApiUrl } from "../config/apiConfig";
import type {
  AssistantSettings,
  ChatMessage,
  ProviderId,
  PublicProviderView,
} from "../types/jarvis";
import { getFreshIdToken } from "./authRepository";

export interface ProviderStatePayload {
  activeProvider: ProviderId;
  providers: PublicProviderView[];
}

export interface ChatCompletionResult {
  reply: string;
  providerId: ProviderId;
}

async function authHeaders(extra?: Record<string, string>) {
  const token = await getFreshIdToken();
  return {
    Authorization: `Bearer ${token}`,
    ...(extra || {}),
  };
}

export async function fetchProvidersState(): Promise<ProviderStatePayload> {
  const res = await fetch(resolveApiUrl("/api/providers"), {
    headers: await authHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || "Unable to load AI providers.");
  }
  return {
    activeProvider: data.activeProvider,
    providers: Array.isArray(data.providers) ? data.providers : [],
  };
}

export async function selectActiveProvider(
  providerId: ProviderId
): Promise<ProviderStatePayload> {
  const res = await fetch(resolveApiUrl("/api/providers/select"), {
    method: "POST",
    headers: await authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ providerId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || "Unable to switch AI provider.");
  }
  return {
    activeProvider: data.activeProvider,
    providers: Array.isArray(data.providers) ? data.providers : [],
  };
}

export async function configureProvider(params: {
  providerId: ProviderId;
  apiKey?: string;
  customEndpoint?: string;
  setActive?: boolean;
}): Promise<{
  ok: boolean;
  message: string;
  activeProvider: ProviderId;
  providers: PublicProviderView[];
}> {
  const res = await fetch(resolveApiUrl("/api/providers/configure"), {
    method: "POST",
    headers: await authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || "Failed to save provider configuration.");
  }
  return {
    ok: true,
    message: data.message || "Configuration updated.",
    activeProvider: data.activeProvider,
    providers: Array.isArray(data.providers) ? data.providers : [],
  };
}

export async function testProvider(providerId: ProviderId): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
  activeProvider: ProviderId;
  providers: PublicProviderView[];
}> {
  const res = await fetch(resolveApiUrl("/api/providers/test"), {
    method: "POST",
    headers: await authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ providerId }),
  });
  const data = await res.json().catch(() => ({}));
  return {
    ok: Boolean(data?.ok),
    latencyMs: Number(data?.latencyMs || 0),
    message: String(
      data?.message || data?.error || "Connection test finished."
    ),
    activeProvider: data.activeProvider,
    providers: Array.isArray(data.providers) ? data.providers : [],
  };
}

export async function deleteProviderKey(
  providerId: ProviderId
): Promise<ProviderStatePayload> {
  const res = await fetch(resolveApiUrl(`/api/providers/${providerId}/key`), {
    method: "DELETE",
    headers: await authHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || "Failed to remove API key.");
  }
  return {
    activeProvider: data.activeProvider,
    providers: Array.isArray(data.providers) ? data.providers : [],
  };
}

export async function requestChatCompletion(params: {
  messages: ChatMessage[];
  settings: AssistantSettings;
  voiceMode?: boolean;
  signal?: AbortSignal;
}): Promise<ChatCompletionResult> {
  const res = await fetch(resolveApiUrl("/api/chat"), {
    method: "POST",
    headers: await authHeaders({ "Content-Type": "application/json" }),
    signal: params.signal,
    body: JSON.stringify({
      messages: params.messages
        .filter((m) => !m.error)
        .map((m) => ({ role: m.role, content: m.content })),
      providerId: params.settings.activeProvider,
      systemInstruction: params.settings.personalization,
      userName: params.settings.userName,
      language: params.settings.language,
      maxMemoryFragments: params.settings.maxMemoryFragments,
      voiceMode: Boolean(params.voiceMode),
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed with HTTP ${res.status}`);
  }

  const reply = String(data?.reply || "").trim();
  if (!reply) {
    throw new Error("AI provider returned an empty response. Please retry.");
  }

  return {
    reply,
    providerId: data.providerId,
  };
}

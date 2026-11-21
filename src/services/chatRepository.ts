import { getSafeApiOriginLabel, resolveApiUrl } from "../config/apiConfig";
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

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export function sanitizeDiagnosticMessage(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(
      /\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-[0-9A-Za-z\-_]{12,})\b/g,
      "[REDACTED_KEY]"
    )
    .trim()
    .slice(0, 260);
}

function logApiDiagnostic(
  method: string,
  path: string,
  status: number,
  message: string
): void {
  console.warn("[JARVIS API]", {
    method,
    path,
    status,
    error: sanitizeDiagnosticMessage(message),
  });
}

async function authHeaders(
  forceRefresh = false,
  extra?: Record<string, string>
) {
  const token = await getFreshIdToken(forceRefresh);
  return {
    Authorization: `Bearer ${token}`,
    ...(extra || {}),
  };
}

async function fetchApiJson<T = Record<string, unknown>>(params: {
  path: string;
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  allowStatusCodes?: number[];
}): Promise<{ status: number; data: T }> {
  const method = params.method || "GET";
  const url = resolveApiUrl(params.path);
  const extraHeaders =
    params.body !== undefined ? { "Content-Type": "application/json" } : undefined;
  const serializedBody =
    params.body !== undefined ? JSON.stringify(params.body) : undefined;

  const execute = async (forceRefresh: boolean) =>
    fetch(url, {
      method,
      headers: await authHeaders(forceRefresh, extraHeaders),
      signal: params.signal,
      body: serializedBody,
    });

  let res: Response;
  try {
    res = await execute(false);
    if (res.status === 401 && !params.signal?.aborted) {
      res = await execute(true);
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    const origin = getSafeApiOriginLabel();
    const rawMsg =
      err instanceof Error ? err.message : "Network request failed.";
    const safeMsg = `Unable to reach the JARVIS backend (${origin}). Check your internet connection, CORS settings, and backend deployment.`;
    logApiDiagnostic(method, params.path, 0, `${rawMsg} -> ${safeMsg}`);
    throw new ApiRequestError(safeMsg, 0, "NETWORK_ERROR");
  }

  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  const isJson = contentType.includes("application/json");

  if (!isJson) {
    const origin = getSafeApiOriginLabel();
    const msg =
      res.status === 404
        ? `Backend endpoint ${params.path} returned HTTP 404 from ${origin}. Ensure the JARVIS backend is deployed at this URL.`
        : `Backend returned an unexpected non-JSON response (HTTP ${res.status}) from ${origin}. Check backend deployment and auth proxy settings.`;
    logApiDiagnostic(
      method,
      params.path,
      res.status,
      `Non-JSON content-type="${contentType || "unknown"}"`
    );
    throw new ApiRequestError(msg, res.status || 502, "NON_JSON_RESPONSE");
  }

  const data = (await res.json().catch(() => null)) as
    | (T & { error?: string; code?: string })
    | null;

  if (!data || typeof data !== "object") {
    const msg = `Invalid JSON response from backend (HTTP ${res.status}).`;
    logApiDiagnostic(method, params.path, res.status, msg);
    throw new ApiRequestError(msg, res.status || 502, "INVALID_JSON");
  }

  const allowed = params.allowStatusCodes || [];
  if (!res.ok && !allowed.includes(res.status)) {
    const rawError =
      typeof data.error === "string" && data.error.trim()
        ? data.error.trim()
        : `Request failed with HTTP ${res.status}.`;
    const safeError = sanitizeDiagnosticMessage(rawError);
    logApiDiagnostic(method, params.path, res.status, safeError);
    throw new ApiRequestError(
      safeError,
      res.status,
      typeof data.code === "string" ? data.code : undefined
    );
  }

  return { status: res.status, data };
}

function parseProviderStatePayload(
  data: Partial<ProviderStatePayload>,
  path: string,
  status: number
): ProviderStatePayload {
  if (!Array.isArray(data.providers)) {
    const msg = `Backend response for ${path} did not include a provider list.`;
    logApiDiagnostic("GET", path, status, msg);
    throw new ApiRequestError(msg, status || 502, "MALFORMED_PROVIDER_PAYLOAD");
  }

  return {
    activeProvider: data.activeProvider || "gemini",
    providers: data.providers,
  };
}

export async function fetchProvidersState(
  signal?: AbortSignal
): Promise<ProviderStatePayload> {
  const { status, data } = await fetchApiJson<Partial<ProviderStatePayload>>({
    path: "/api/providers",
    method: "GET",
    signal,
  });
  return parseProviderStatePayload(data, "/api/providers", status);
}

export async function selectActiveProvider(
  providerId: ProviderId
): Promise<ProviderStatePayload> {
  const { status, data } = await fetchApiJson<Partial<ProviderStatePayload>>({
    path: "/api/providers/select",
    method: "POST",
    body: { providerId },
  });
  return parseProviderStatePayload(data, "/api/providers/select", status);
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
  const { status, data } = await fetchApiJson<
    Partial<ProviderStatePayload> & { ok?: boolean; message?: string }
  >({
    path: "/api/providers/configure",
    method: "POST",
    body: params,
  });
  const parsed = parseProviderStatePayload(
    data,
    "/api/providers/configure",
    status
  );
  return {
    ok: true,
    message: data.message || "Configuration updated.",
    activeProvider: parsed.activeProvider,
    providers: parsed.providers,
  };
}

export async function testProvider(providerId: ProviderId): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
  activeProvider: ProviderId;
  providers: PublicProviderView[];
}> {
  const { status, data } = await fetchApiJson<
    Partial<ProviderStatePayload> & {
      ok?: boolean;
      latencyMs?: number;
      message?: string;
      error?: string;
    }
  >({
    path: "/api/providers/test",
    method: "POST",
    body: { providerId },
    allowStatusCodes: [400],
  });

  if (status === 400 && !Array.isArray(data.providers)) {
    throw new ApiRequestError(
      sanitizeDiagnosticMessage(
        String(data.error || data.message || "Connection test failed.")
      ),
      status
    );
  }

  const parsed = parseProviderStatePayload(
    data,
    "/api/providers/test",
    status
  );
  return {
    ok: Boolean(data.ok),
    latencyMs: Number(data.latencyMs || 0),
    message: sanitizeDiagnosticMessage(
      String(data.message || data.error || "Connection test finished.")
    ),
    activeProvider: parsed.activeProvider,
    providers: parsed.providers,
  };
}

export async function deleteProviderKey(
  providerId: ProviderId
): Promise<ProviderStatePayload> {
  const path = `/api/providers/${providerId}/key`;
  const { status, data } = await fetchApiJson<Partial<ProviderStatePayload>>({
    path,
    method: "DELETE",
  });
  return parseProviderStatePayload(data, path, status);
}

export async function requestChatCompletion(params: {
  messages: ChatMessage[];
  settings: AssistantSettings;
  voiceMode?: boolean;
  signal?: AbortSignal;
}): Promise<ChatCompletionResult> {
  const { data } = await fetchApiJson<{
    reply?: string;
    providerId?: ProviderId;
  }>({
    path: "/api/chat",
    method: "POST",
    signal: params.signal,
    body: {
      messages: params.messages
        .filter((m) => !m.error)
        .map((m) => ({ role: m.role, content: m.content })),
      providerId: params.settings.activeProvider,
      systemInstruction: params.settings.personalization,
      userName: params.settings.userName,
      language: params.settings.language,
      maxMemoryFragments: params.settings.maxMemoryFragments,
      voiceMode: Boolean(params.voiceMode),
    },
  });

  const reply = String(data?.reply || "").trim();
  if (!reply) {
    throw new Error("AI provider returned an empty response. Please retry.");
  }

  return {
    reply,
    providerId: data.providerId || params.settings.activeProvider,
  };
}

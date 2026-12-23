import type {
  ApiProtocolId,
  BuiltInProviderId,
  ManagedUsageLimitsConfig,
  ProviderLimitPolicy,
} from "../../types/jarvis";
import { getCachedPlatformConfig } from "../platform/platformConfigService";
import type { CentralCapabilityKey } from "../routing/capabilityRegistry";

/**
 * CENTRALIZED DEVELOPER CONFIGURATION FOR JARVIS MANAGED AI
 * -----------------------------------------------------------
 * Update credentials, routing preferences, provider enable flags, and usage limits
 * in this single module (or via VITE_MANAGED_* build-time environment variables).
 *
 * IMPORTANT SECURITY DISCLOSURE:
 * Because this app runs without a mandatory remote server backend, any credentials
 * bundled into a client build are extractable by inspecting the compiled bundle or
 * device traffic. Obfuscation only raises the bar against casual inspection and is
 * NOT a substitute for server-side secret isolation. Never store production billing
 * secrets with unrestricted spend in a client-distributed build.
 */

export const MAX_MANAGED_KEY_SLOTS = 5;

export interface ManagedKeySlotConfig {
  slotId: string;
  priority: number;
  /** Plain build-time key (from env) OR obfuscated string prefixed with "obf1:" */
  rawOrObfuscatedKey: string;
  enabled: boolean;
}

export interface ManagedProviderConfig {
  providerId: BuiltInProviderId;
  protocol: ApiProtocolId;
  baseUrl: string;
  /** "worker" delegates authentication and upstream API keys to the remote Cloudflare Worker. */
  authMode?: "key_slots" | "worker";
  accountId?: string;
  enabled: boolean;
  priority: number;
  capabilities: Partial<Record<CentralCapabilityKey, boolean>>;
  keySlots: ManagedKeySlotConfig[];
}

/**
 * Early-launch user quota defaults.
 * Substantially increased from the original restrictive launch caps
 * (60/day, 25/chat, 4k input) while keeping anti-abuse guards active.
 * Always configurable remotely from the backend / future Central Admin Portal.
 */
export const DEFAULT_MANAGED_USAGE_LIMITS: ManagedUsageLimitsConfig = {
  dailyRequests: 500,
  monthlyRequests: 10_000,
  perChatRequests: 250,
  maxInputChars: 32_000,
  maxOutputChars: 32_000,
  dailyTotalChars: 2_000_000,
  monthlyTotalChars: 30_000_000,
  cooldownMs: 500,
  requestsPerMinute: 60,
  modelsRequestsPerMinute: 30,
  maxMessages: 120,
  maxCompletionTokens: 8_192,
};

/**
 * Separate higher quota tier for verified administrators.
 * Still bounded to respect real upstream provider restrictions.
 */
export const DEFAULT_ADMIN_MANAGED_USAGE_LIMITS: ManagedUsageLimitsConfig = {
  dailyRequests: 2_000,
  monthlyRequests: 50_000,
  perChatRequests: 1_000,
  maxInputChars: 64_000,
  maxOutputChars: 64_000,
  dailyTotalChars: 10_000_000,
  monthlyTotalChars: 200_000_000,
  cooldownMs: 0,
  requestsPerMinute: 120,
  modelsRequestsPerMinute: 60,
  maxMessages: 200,
  maxCompletionTokens: 8_192,
};

/**
 * Honest provider-specific soft limits documenting real upstream rate-limit caps.
 * Never claim unlimited API usage when a provider enforces free-tier or account limits.
 */
export const DEFAULT_PROVIDER_LIMIT_POLICIES: Partial<
  Record<BuiltInProviderId, ProviderLimitPolicy>
> = {
  groq: {
    enabled: true,
    requestsPerMinute: 30,
    dailyRequestsSoftCap: 1_000,
    maxCompletionTokens: 8_192,
    notes: "Subject to Groq free-tier RPM/TPM/RPD limits per API key and model.",
  },
  gemini: {
    enabled: true,
    requestsPerMinute: 15,
    dailyRequestsSoftCap: 1_500,
    maxCompletionTokens: 8_192,
    notes: "Subject to Google AI Studio free-tier or project quota limits.",
  },
  openrouter: {
    enabled: true,
    requestsPerMinute: 20,
    dailyRequestsSoftCap: 200,
    maxCompletionTokens: 8_192,
    notes: "Subject to OpenRouter :free rate limits or account credit balance.",
  },
  cloudflare: {
    enabled: true,
    requestsPerMinute: 30,
    dailyRequestsSoftCap: 1_000,
    maxCompletionTokens: 4_096,
    notes: "Subject to Cloudflare Workers AI daily neuron allowance.",
  },
  openai: {
    enabled: true,
    requestsPerMinute: 60,
    dailyRequestsSoftCap: 2_000,
    maxCompletionTokens: 8_192,
    notes: "Subject to OpenAI organization tier rate limits.",
  },
  anthropic: {
    enabled: true,
    requestsPerMinute: 50,
    dailyRequestsSoftCap: 2_000,
    maxCompletionTokens: 8_192,
    notes: "Subject to Anthropic workspace tier rate limits.",
  },
};

/**
 * Task-based routing preference order for Managed AI.
 * Preferences only — never permanent provider locks. JARVIS dynamically discovers
 * live models per credential and automatically fails over to the next compatible candidate.
 */
export const MANAGED_CAPABILITY_ROUTING_ORDER: Record<
  CentralCapabilityKey,
  BuiltInProviderId[]
> = {
  chat: [
    "groq",
    "openrouter",
    "gemini",
    "kilo_gateway",
    "omniroute",
    "openai",
    "anthropic",
    "deepseek",
    "xai",
    "mistral",
  ],
  reasoning: [
    "kilo_gateway",
    "openrouter",
    "gemini",
    "groq",
    "openai",
    "anthropic",
    "deepseek",
    "xai",
    "omniroute",
  ],
  vision: [
    "gemini",
    "openrouter",
    "openai",
    "anthropic",
    "kilo_gateway",
    "groq",
    "xai",
  ],
  image_understanding: [
    "gemini",
    "openrouter",
    "openai",
    "anthropic",
    "kilo_gateway",
    "groq",
    "xai",
  ],
  image_generation: [
    "openrouter",
    "gemini",
    "cloudflare",
    "openai",
    "together",
    "fireworks",
    "huggingface",
    "pollinations",
  ],
  image_editing: ["gemini", "openrouter", "openai"],
  document_analysis: [
    "gemini",
    "openrouter",
    "anthropic",
    "kilo_gateway",
    "openai",
    "groq",
  ],
  stt: ["groq", "openai"],
  tts: ["openai", "elevenlabs", "gemini"],
  realtime_voice: ["gemini", "openai"],
  embeddings: ["openai", "gemini", "openrouter", "together", "mistral"],
};

const OBF_MASK = [0x4a, 0x41, 0x52, 0x56, 0x49, 0x53, 0x2d, 0x4d]; // "JARVIS-M"

/**
 * Lightweight reversible obfuscation helper for build-time managed strings.
 * Prevents casual plaintext grepping in compiled assets. NOT cryptographic security.
 */
export function encodeObfuscatedManagedValue(plain: string): string {
  const bytes = new TextEncoder().encode(plain);
  const xored = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    xored[i] = bytes[i] ^ OBF_MASK[i % OBF_MASK.length];
  }
  let binary = "";
  for (let i = 0; i < xored.length; i += 1) {
    binary += String.fromCharCode(xored[i]);
  }
  const b64 =
    typeof btoa === "function"
      ? btoa(binary)
      : Buffer.from(binary, "binary").toString("base64");
  return `obf1:${b64}`;
}

export function decodeManagedKeyValue(value: string): string {
  const trimmed = (value || "").trim();
  if (!trimmed) return "";
  if (!trimmed.startsWith("obf1:")) return trimmed;
  try {
    const b64 = trimmed.slice(5);
    const binary =
      typeof atob === "function"
        ? atob(b64)
        : Buffer.from(b64, "base64").toString("binary");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i) ^ OBF_MASK[i % OBF_MASK.length];
    }
    return new TextDecoder().decode(bytes).trim();
  } catch {
    return "";
  }
}

function readBuildEnv(name: string): string {
  try {
    const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
    if (metaEnv && typeof metaEnv[name] === "string") {
      return metaEnv[name] || "";
    }
  } catch {
    // Non-Vite runtime (e.g. Node tests)
  }
  try {
    if (typeof process !== "undefined" && process.env && typeof process.env[name] === "string") {
      return process.env[name] || "";
    }
  } catch {
    // Browser environment
  }
  return "";
}

function buildSlotsFromEnv(prefix: string): ManagedKeySlotConfig[] {
  const slots: ManagedKeySlotConfig[] = [];
  for (let i = 1; i <= MAX_MANAGED_KEY_SLOTS; i += 1) {
    const raw = readBuildEnv(`${prefix}_KEY_${i}`).trim();
    if (!raw) continue;
    slots.push({
      slotId: `slot_${i}`,
      priority: i,
      rawOrObfuscatedKey: raw,
      enabled: true,
    });
  }
  return slots;
}

function normalizeManagedWorkerUrl(raw: string): string {
  const trimmed = (raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const isLocalDevHost =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "[::1]";
    if (parsed.protocol === "https:") {
      return trimmed;
    }
    if (parsed.protocol === "http:" && isLocalDevHost) {
      return trimmed;
    }
    return "";
  } catch {
    return "";
  }
}

let testProvidersOverride: ManagedProviderConfig[] | null = null;
let testLimitsOverride: Partial<ManagedUsageLimitsConfig> | null = null;
let testWorkerUrlOverride: string | null | undefined = undefined;

export function setManagedConfigOverridesForTests(overrides: {
  providers?: ManagedProviderConfig[] | null;
  limits?: Partial<ManagedUsageLimitsConfig> | null;
  workerUrl?: string | null;
}): void {
  if ("providers" in overrides) {
    testProvidersOverride = overrides.providers ?? null;
  }
  if ("limits" in overrides) {
    testLimitsOverride = overrides.limits ?? null;
  }
  if ("workerUrl" in overrides) {
    testWorkerUrlOverride = overrides.workerUrl;
  }
}

/**
 * Public, non-secret deployed Cloudflare Worker endpoint for JARVIS Managed AI.
 * GROQ_API_KEY stays strictly inside Cloudflare Worker Secrets.
 */
export const DEFAULT_MANAGED_WORKER_URL =
  "https://jarvis-managed-ai.ajmainadilyt.workers.dev";

/**
 * Resolves the public Cloudflare Worker base URL for Managed AI.
 * Checks VITE_MANAGED_AI_WORKER_URL first, then VITE_API_BASE_URL, then the
 * deployed default Worker URL. Never contains API keys or secrets.
 */
export function getManagedWorkerUrl(): string {
  if (testWorkerUrlOverride !== undefined) {
    return normalizeManagedWorkerUrl(testWorkerUrlOverride || "");
  }
  const explicitWorker = readBuildEnv("VITE_MANAGED_AI_WORKER_URL");
  if (explicitWorker.trim()) {
    return normalizeManagedWorkerUrl(explicitWorker);
  }
  const apiBase = readBuildEnv("VITE_API_BASE_URL");
  if (apiBase.trim()) {
    return normalizeManagedWorkerUrl(apiBase);
  }
  return normalizeManagedWorkerUrl(DEFAULT_MANAGED_WORKER_URL);
}

export function getManagedUsageLimits(options?: {
  isAdmin?: boolean;
}): ManagedUsageLimitsConfig {
  const cached = getCachedPlatformConfig();
  const useAdmin =
    options?.isAdmin !== undefined ? options.isAdmin : Boolean(cached?.isAdmin);
  const base = useAdmin
    ? DEFAULT_ADMIN_MANAGED_USAGE_LIMITS
    : DEFAULT_MANAGED_USAGE_LIMITS;
  const remoteTier = useAdmin
    ? cached?.quotas?.admin
    : cached?.quotas?.user;
  return {
    ...base,
    ...(remoteTier || {}),
    ...(testLimitsOverride || {}),
  };
}

export function getManagedProviderConfigs(): ManagedProviderConfig[] {
  if (testProvidersOverride) {
    return testProvidersOverride
      .filter((p) => p.enabled)
      .map((p) => ({
        ...p,
        keySlots:
          p.authMode === "worker"
            ? []
            : p.keySlots
                .filter((s) => s.enabled && decodeManagedKeyValue(s.rawOrObfuscatedKey).length > 0)
                .slice(0, MAX_MANAGED_KEY_SLOTS)
                .sort((a, b) => a.priority - b.priority),
      }))
      .filter((p) => (p.authMode === "worker" && Boolean(p.baseUrl)) || p.keySlots.length > 0)
      .sort((a, b) => a.priority - b.priority);
  }

  const workerUrl = getManagedWorkerUrl();
  const defaults: ManagedProviderConfig[] = [
    {
      providerId: "groq",
      protocol: "openai_chat",
      baseUrl: workerUrl,
      authMode: "worker",
      enabled: Boolean(workerUrl),
      priority: 1,
      capabilities: { chat: true, reasoning: true, vision: true, image_understanding: true, stt: true },
      keySlots: [],
    },
    {
      providerId: "gemini",
      protocol: "gemini_direct",
      baseUrl: "https://generativelanguage.googleapis.com",
      enabled: true,
      priority: 2,
      capabilities: {
        chat: true,
        reasoning: true,
        vision: true,
        image_understanding: true,
        image_generation: true,
        image_editing: true,
        document_analysis: true,
        tts: true,
        realtime_voice: true,
        embeddings: true,
      },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_GEMINI"),
    },
    {
      providerId: "openrouter",
      protocol: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      enabled: true,
      priority: 3,
      capabilities: {
        chat: true,
        reasoning: true,
        vision: true,
        image_understanding: true,
        image_generation: true,
        image_editing: true,
        document_analysis: true,
        embeddings: true,
      },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_OPENROUTER"),
    },
    {
      providerId: "kilo_gateway",
      protocol: "openai_chat",
      baseUrl:
        readBuildEnv("VITE_MANAGED_KILO_BASE_URL").trim() ||
        "https://api.kilo.ai/api/gateway",
      enabled: true,
      priority: 4,
      capabilities: {
        chat: true,
        reasoning: true,
        vision: true,
        image_understanding: true,
        document_analysis: true,
      },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_KILO"),
    },
    {
      providerId: "omniroute",
      protocol: "openai_chat",
      baseUrl: readBuildEnv("VITE_MANAGED_OMNIROUTE_BASE_URL").trim(),
      enabled: Boolean(readBuildEnv("VITE_MANAGED_OMNIROUTE_BASE_URL").trim()),
      priority: 5,
      capabilities: { chat: true, reasoning: true, vision: true, image_understanding: true },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_OMNIROUTE"),
    },
    {
      providerId: "openai",
      protocol: "openai_responses",
      baseUrl: "https://api.openai.com/v1",
      enabled: true,
      priority: 6,
      capabilities: {
        chat: true,
        reasoning: true,
        vision: true,
        image_understanding: true,
        image_generation: true,
        image_editing: true,
        document_analysis: true,
        stt: true,
        tts: true,
        realtime_voice: true,
        embeddings: true,
      },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_OPENAI"),
    },
    {
      providerId: "anthropic",
      protocol: "anthropic_messages",
      baseUrl: "https://api.anthropic.com",
      enabled: true,
      priority: 7,
      capabilities: {
        chat: true,
        reasoning: true,
        vision: true,
        image_understanding: true,
        document_analysis: true,
      },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_ANTHROPIC"),
    },
    {
      providerId: "deepseek",
      protocol: "openai_chat",
      baseUrl: "https://api.deepseek.com",
      enabled: true,
      priority: 8,
      capabilities: { chat: true, reasoning: true },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_DEEPSEEK"),
    },
    {
      providerId: "xai",
      protocol: "openai_chat",
      baseUrl: "https://api.x.ai/v1",
      enabled: true,
      priority: 9,
      capabilities: { chat: true, reasoning: true, vision: true, image_understanding: true },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_XAI"),
    },
    {
      providerId: "mistral",
      protocol: "openai_chat",
      baseUrl: "https://api.mistral.ai/v1",
      enabled: true,
      priority: 10,
      capabilities: { chat: true, embeddings: true },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_MISTRAL"),
    },
    {
      providerId: "cloudflare",
      protocol: "cloudflare_workers_ai",
      baseUrl: "https://api.cloudflare.com/client/v4",
      accountId: readBuildEnv("VITE_MANAGED_CLOUDFLARE_ACCOUNT_ID").trim() || undefined,
      enabled: Boolean(readBuildEnv("VITE_MANAGED_CLOUDFLARE_ACCOUNT_ID").trim()),
      priority: 11,
      capabilities: { image_generation: true },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_CLOUDFLARE"),
    },
    {
      providerId: "elevenlabs",
      protocol: "elevenlabs_tts",
      baseUrl: "https://api.elevenlabs.io",
      enabled: true,
      priority: 12,
      capabilities: { tts: true },
      keySlots: buildSlotsFromEnv("VITE_MANAGED_ELEVENLABS"),
    },
  ];

  return defaults
    .filter((p) => p.enabled && p.baseUrl)
    .map((p) => ({
      ...p,
      keySlots:
        p.authMode === "worker"
          ? []
          : p.keySlots
              .filter((s) => s.enabled && decodeManagedKeyValue(s.rawOrObfuscatedKey).length > 0)
              .slice(0, MAX_MANAGED_KEY_SLOTS)
              .sort((a, b) => a.priority - b.priority),
    }))
    .filter((p) => (p.authMode === "worker" && Boolean(p.baseUrl)) || p.keySlots.length > 0)
    .sort((a, b) => a.priority - b.priority);
}

/**
 * Returns whether at least one managed backend (Worker endpoint or legacy slot)
 * is configured. Exposes NO keys, slot counts, or provider identifiers.
 */
export function isManagedAiConfigured(): boolean {
  return getManagedProviderConfigs().some(
    (p) => (p.authMode === "worker" && Boolean(p.baseUrl)) || p.keySlots.length > 0
  );
}

/**
 * Collects all decoded managed secret strings strictly for in-memory redaction.
 * Never log, serialize, or return this list to any UI component.
 */
export function getAllManagedSecretsForRedaction(): string[] {
  const secrets: string[] = [];
  for (const cfg of getManagedProviderConfigs()) {
    for (const slot of cfg.keySlots) {
      const val = decodeManagedKeyValue(slot.rawOrObfuscatedKey);
      if (val && val.length >= 6) {
        secrets.push(val);
      }
    }
  }
  return secrets;
}

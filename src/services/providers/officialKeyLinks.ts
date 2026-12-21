import type { BuiltInProviderId } from "../../types/jarvis";

export type ProviderCategory = "direct_provider" | "gateway";

export interface OfficialProviderLinkMeta {
  providerType: BuiltInProviderId;
  category: ProviderCategory;
  officialKeyUrl: string;
  officialKeyLabel: string;
  officialDocsUrl: string;
  securityNote: string;
  defaultBaseUrlHint?: string;
}

/**
 * Single source of truth for verified official API key creation URLs
 * and Direct Provider vs. AI Gateway categorization.
 * Every URL here points strictly to the vendor's official platform console.
 */
export const OFFICIAL_PROVIDER_LINKS: Record<
  BuiltInProviderId,
  OfficialProviderLinkMeta
> = {
  gemini: {
    providerType: "gemini",
    category: "direct_provider",
    officialKeyUrl: "https://aistudio.google.com/app/apikey",
    officialKeyLabel: "Google AI Studio",
    officialDocsUrl: "https://ai.google.dev/gemini-api/docs",
    securityNote:
      "Keys are stored encrypted locally on this device and never sent to cloud sync.",
  },
  groq: {
    providerType: "groq",
    category: "direct_provider",
    officialKeyUrl: "https://console.groq.com/keys",
    officialKeyLabel: "Groq Console",
    officialDocsUrl: "https://console.groq.com/docs/api-reference",
    securityNote:
      "Add multiple Groq keys for automatic rate-limit rotation and fast fallback.",
  },
  openai: {
    providerType: "openai",
    category: "direct_provider",
    officialKeyUrl: "https://platform.openai.com/api-keys",
    officialKeyLabel: "OpenAI Platform",
    officialDocsUrl: "https://platform.openai.com/docs/api-reference",
    securityNote:
      "OpenAI keys stay encrypted locally. Set spending limits in your OpenAI console.",
  },
  anthropic: {
    providerType: "anthropic",
    category: "direct_provider",
    officialKeyUrl: "https://platform.claude.com",
    officialKeyLabel: "Claude Console",
    officialDocsUrl: "https://docs.anthropic.com/en/api/messages",
    securityNote:
      "Create your Anthropic key on platform.claude.com and paste it below.",
  },
  deepseek: {
    providerType: "deepseek",
    category: "direct_provider",
    officialKeyUrl: "https://platform.deepseek.com",
    officialKeyLabel: "DeepSeek Platform",
    officialDocsUrl: "https://api-docs.deepseek.com/",
    securityNote:
      "DeepSeek keys are stored locally only and never included in backups.",
  },
  xai: {
    providerType: "xai",
    category: "direct_provider",
    officialKeyUrl: "https://console.x.ai",
    officialKeyLabel: "xAI Console",
    officialDocsUrl: "https://docs.x.ai/",
    securityNote:
      "Generate a Grok API key in xAI Console and paste it securely here.",
  },
  mistral: {
    providerType: "mistral",
    category: "direct_provider",
    officialKeyUrl: "https://console.mistral.ai/api-keys",
    officialKeyLabel: "Mistral Console",
    officialDocsUrl: "https://docs.mistral.ai/",
    securityNote: "Stored locally in encrypted device storage.",
  },
  together: {
    providerType: "together",
    category: "direct_provider",
    officialKeyUrl: "https://api.together.ai/settings/api-keys",
    officialKeyLabel: "Together AI",
    officialDocsUrl: "https://docs.together.ai/",
    securityNote: "Stored locally in encrypted device storage.",
  },
  fireworks: {
    providerType: "fireworks",
    category: "direct_provider",
    officialKeyUrl: "https://fireworks.ai/account/api-keys",
    officialKeyLabel: "Fireworks AI",
    officialDocsUrl: "https://docs.fireworks.ai/",
    securityNote: "Stored locally in encrypted device storage.",
  },
  cloudflare: {
    providerType: "cloudflare",
    category: "direct_provider",
    officialKeyUrl: "https://dash.cloudflare.com/profile/api-tokens",
    officialKeyLabel: "Cloudflare Dashboard",
    officialDocsUrl: "https://developers.cloudflare.com/workers-ai/",
    securityNote:
      "Use a scoped Workers AI token only; stored locally on this device.",
  },
  huggingface: {
    providerType: "huggingface",
    category: "direct_provider",
    officialKeyUrl: "https://huggingface.co/settings/tokens",
    officialKeyLabel: "Hugging Face Tokens",
    officialDocsUrl: "https://huggingface.co/docs/api-inference",
    securityNote: "Use a fine-grained Inference token with minimal scope.",
  },
  pollinations: {
    providerType: "pollinations",
    category: "direct_provider",
    officialKeyUrl: "https://enter.pollinations.ai/",
    officialKeyLabel: "Pollinations Portal",
    officialDocsUrl: "https://enter.pollinations.ai/",
    securityNote: "Paste your Pollen API key; JARVIS stores it locally only.",
  },
  elevenlabs: {
    providerType: "elevenlabs",
    category: "direct_provider",
    officialKeyUrl: "https://elevenlabs.io/app/settings/api-keys",
    officialKeyLabel: "ElevenLabs Keys",
    officialDocsUrl: "https://elevenlabs.io/docs/api-reference",
    securityNote: "Used exclusively for Text-to-Speech synthesis.",
  },
  // ── AI Gateways / Routers (Strictly Separate Section) ──────────────────
  openrouter: {
    providerType: "openrouter",
    category: "gateway",
    officialKeyUrl: "https://openrouter.ai/keys",
    officialKeyLabel: "OpenRouter Keys",
    officialDocsUrl: "https://openrouter.ai/docs",
    defaultBaseUrlHint: "https://openrouter.ai/api/v1",
    securityNote:
      "Single gateway key routing across many models. Keep spending caps enabled.",
  },
  omniroute: {
    providerType: "omniroute",
    category: "gateway",
    officialKeyUrl: "https://omniroute.online",
    officialKeyLabel: "OmniRoute Dashboard",
    officialDocsUrl: "https://github.com/cheaper-inference/OmniRoute",
    defaultBaseUrlHint: "https://your-omniroute-host/v1",
    securityNote:
      "OmniRoute is self-hosted (local default http://localhost:20128/v1). Create keys in its Endpoints tab.",
  },
  kilo_gateway: {
    providerType: "kilo_gateway",
    category: "gateway",
    officialKeyUrl: "https://app.kilo.ai",
    officialKeyLabel: "Kilo Personal Access Token",
    officialDocsUrl: "https://app.kilo.ai",
    defaultBaseUrlHint: "https://api.kilo.ai/api/gateway",
    securityNote:
      "Sign in at app.kilo.ai to create a Personal Access Token for the Kilo Gateway.",
  },
  openai_compatible: {
    providerType: "openai_compatible",
    category: "gateway",
    officialKeyUrl: "",
    officialKeyLabel: "Custom Key URL",
    officialDocsUrl: "https://platform.openai.com/docs/api-reference",
    securityNote:
      "Only connect to trusted HTTPS endpoints. JARVIS never sends keys elsewhere.",
  },
  custom_http: {
    providerType: "custom_http",
    category: "direct_provider",
    officialKeyUrl: "",
    officialKeyLabel: "Custom Key URL",
    officialDocsUrl: "",
    securityNote:
      "Only connect to trusted HTTPS endpoints. Credentials stay on this device.",
  },
};

export const PRIMARY_DIRECT_PROVIDERS: BuiltInProviderId[] = [
  "gemini",
  "groq",
  "openai",
  "anthropic",
  "deepseek",
  "xai",
];

export const SECONDARY_DIRECT_PROVIDERS: BuiltInProviderId[] = [
  "mistral",
  "together",
  "fireworks",
  "cloudflare",
  "huggingface",
  "pollinations",
  "elevenlabs",
  "custom_http",
];

export const PRIMARY_GATEWAYS: BuiltInProviderId[] = [
  "openrouter",
  "kilo_gateway",
  "omniroute",
  "openai_compatible",
];

export function isGatewayProviderType(providerType: BuiltInProviderId): boolean {
  return OFFICIAL_PROVIDER_LINKS[providerType]?.category === "gateway";
}

export function getOfficialKeyUrl(
  providerType: BuiltInProviderId,
  customOverrideUrl?: string
): string {
  const custom = (customOverrideUrl || "").trim();
  if (custom) {
    try {
      const parsed = new URL(custom);
      if (parsed.protocol === "https:") {
        return parsed.toString();
      }
      return "";
    } catch {
      return "";
    }
  }
  return OFFICIAL_PROVIDER_LINKS[providerType]?.officialKeyUrl || "";
}

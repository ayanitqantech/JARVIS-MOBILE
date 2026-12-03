import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  findImageModelSpec,
  getDefaultImageModelForProvider,
  getImageModelsForProvider,
} from "../../services/image/imageModelRegistry";
import {
  clearCloudflareToken,
  fetchUnifiedImageStatus,
  runPaidServerImageGenTest,
  saveCloudflareConfig,
  testCloudflareConnection,
  verifyServerImageGenModels,
  type UnifiedImageProviderStatus,
} from "../../services/imageGenService";
import {
  getImageFileSettings,
  saveImageFileSettings,
} from "../../services/localAccountStore";
import { getMergedModelsForInstance } from "../../services/providers/universalModelRegistry";
import { ensureUniversalProvidersInitialized } from "../../services/providers/universalProviderService";
import {
  clearTempMediaItems,
  formatBytesCompact,
  getStorageUsageReport,
} from "../../services/storageBudgetService";
import type {
  CloudflareAuthMode,
  ImageAspectRatio,
  ImageFileSettings,
  ImageProviderId,
  ImageQualityTier,
  ImageSlotValidationStatus,
  ProviderId,
  UniversalProviderInstance,
} from "../../types/jarvis";

interface ImageFileSettingsPanelProps {
  uid: string;
  onSettingsChanged?: (next: ImageFileSettings) => void;
}

const VALIDATION_BADGE_MAP: Record<
  ImageSlotValidationStatus,
  { label: string; tone: string }
> = {
  missing_key: {
    label: "Not Configured",
    tone: "border-white/15 bg-white/5 text-slate-400",
  },
  key_authenticated: {
    label: "Server Ready",
    tone: "border-sky-400/30 bg-sky-500/15 text-sky-200",
  },
  image_model_available: {
    label: "Image Model Available",
    tone: "border-sky-400/30 bg-sky-500/15 text-sky-200",
  },
  generation_tested: {
    label: "Generation Tested",
    tone: "border-emerald-400/30 bg-emerald-500/15 text-emerald-200",
  },
  auth_error: {
    label: "Authentication Error",
    tone: "border-rose-400/30 bg-rose-500/15 text-rose-200",
  },
  billing_required: {
    label: "Billing Required",
    tone: "border-amber-400/35 bg-amber-500/15 text-amber-200",
  },
  quota_exhausted: {
    label: "Quota Exhausted",
    tone: "border-amber-400/35 bg-amber-500/15 text-amber-200",
  },
  temporarily_unavailable: {
    label: "Temporarily Unavailable",
    tone: "border-rose-400/30 bg-rose-500/15 text-rose-200",
  },
};

export function ImageFileSettingsPanel({
  uid,
  onSettingsChanged,
}: ImageFileSettingsPanelProps) {
  const [imageFileSettings, setImageFileSettings] = useState<ImageFileSettings>(
    () => getImageFileSettings(uid)
  );
  const [unifiedStatus, setUnifiedStatus] =
    useState<UnifiedImageProviderStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [cfBusy, setCfBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [cfFeedback, setCfFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [tempUsageLabel, setTempUsageLabel] = useState("");
  const [paidTestOpen, setPaidTestOpen] = useState(false);

  // Cloudflare drafts (token held in state only during editing, saved to Keystore)
  const [cfAccountIdInput, setCfAccountIdInput] = useState(
    () => getImageFileSettings(uid).cloudflareAccountId
  );
  const [cfTokenInput, setCfTokenInput] = useState("");
  const [cfWorkerUrlInput, setCfWorkerUrlInput] = useState(
    () => getImageFileSettings(uid).cloudflareWorkerUrl
  );

  const [universalInstances, setUniversalInstances] = useState<
    UniversalProviderInstance[]
  >([]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [status, instances] = await Promise.all([
        fetchUnifiedImageStatus(uid),
        ensureUniversalProvidersInitialized(uid),
      ]);
      setUnifiedStatus(status);
      setUniversalInstances(instances);
      const usage = getStorageUsageReport(uid);
      setTempUsageLabel(
        `${usage.tempMediaCount} cached image(s) (${formatBytesCompact(
          usage.tempMediaBytes
        )})`
      );
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    const loaded = getImageFileSettings(uid);
    setImageFileSettings(loaded);
    setCfAccountIdInput(loaded.cloudflareAccountId);
    setCfWorkerUrlInput(loaded.cloudflareWorkerUrl);
    setCfTokenInput("");
    void refresh();
  }, [uid, refresh]);

  const updateRoutingPref = (patch: Partial<ImageFileSettings>) => {
    const next = saveImageFileSettings(uid, patch);
    setImageFileSettings(next);
    onSettingsChanged?.(next);
  };

  const toImageProviderId = (providerType: string): ImageProviderId => {
    switch (providerType) {
      case "gemini":
        return "google_gemini";
      case "cloudflare":
      case "openrouter":
      case "openai":
      case "together":
      case "fireworks":
      case "huggingface":
      case "pollinations":
      case "custom_http":
        return providerType;
      default:
        return "openai";
    }
  };

  const handleSelectImageInstance = (nextInstanceId: string) => {
    const inst = universalInstances.find((p) => p.instanceId === nextInstanceId);
    const nextProvider: ImageProviderId = inst
      ? toImageProviderId(inst.providerType)
      : nextInstanceId === "gemini"
        ? "google_gemini"
        : (nextInstanceId as ImageProviderId);
    const merged = inst ? getMergedModelsForInstance(uid, inst) : undefined;
    const models = getImageModelsForProvider(nextProvider, merged);
    const currentSpec = findImageModelSpec(imageFileSettings.imageGenModelId);
    const nextModelId =
      currentSpec && currentSpec.providerId === nextProvider
        ? currentSpec.id
        : models[0]?.id || getDefaultImageModelForProvider(nextProvider);

    updateRoutingPref({
      imageGenProvider: nextProvider,
      imageGenInstanceId: nextInstanceId,
      imageGenModelId: nextModelId,
      userCustomizedImageDefault: true,
      ...(nextProvider !== "cloudflare"
        ? { strictFreeImageProtection: false }
        : {}),
    });
  };

  const handleVerifyModels = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await verifyServerImageGenModels(uid);
      setFeedback({
        ok: res.ok,
        text: res.ok ? `${res.message} (${res.latencyMs} ms)` : res.message,
      });
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPaidTest = async () => {
    setPaidTestOpen(false);
    setBusy(true);
    setFeedback(null);
    try {
      const res = await runPaidServerImageGenTest(uid);
      setFeedback({
        ok: res.ok,
        text: res.ok ? `${res.message} (${res.latencyMs} ms)` : res.message,
      });
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCloudflareSettings = async () => {
    setCfBusy(true);
    setCfFeedback(null);
    try {
      const res = await saveCloudflareConfig({
        uid,
        authMode: imageFileSettings.cloudflareAuthMode,
        accountId: cfAccountIdInput,
        apiToken: cfTokenInput.trim() || undefined,
        workerUrl: cfWorkerUrlInput,
      });
      setCfTokenInput("");
      const updated = getImageFileSettings(uid);
      setImageFileSettings(updated);
      onSettingsChanged?.(updated);
      setCfFeedback({
        ok: true,
        text: res.hasToken
          ? `Cloudflare configuration saved. BYOK token encrypted (${res.maskedToken}).`
          : "Cloudflare settings saved.",
      });
      await refresh();
    } catch (err) {
      setCfFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : "Unable to save Cloudflare settings.",
      });
    } finally {
      setCfBusy(false);
    }
  };

  const handleTestCloudflare = async () => {
    setCfBusy(true);
    setCfFeedback(null);
    try {
      const res = await testCloudflareConnection({
        uid,
        authMode: imageFileSettings.cloudflareAuthMode,
        accountId: cfAccountIdInput,
        apiToken: cfTokenInput.trim() || undefined,
        workerUrl: cfWorkerUrlInput,
      });
      setCfFeedback({
        ok: res.ok,
        text: res.ok ? `${res.message} (${res.latencyMs} ms)` : res.message,
      });
      await refresh();
    } finally {
      setCfBusy(false);
    }
  };

  const handleClearCfToken = async () => {
    setCfBusy(true);
    setCfFeedback(null);
    try {
      await clearCloudflareToken(uid);
      setCfTokenInput("");
      setCfFeedback({
        ok: true,
        text: "Removed Cloudflare BYOK token from Android Keystore.",
      });
      await refresh();
    } finally {
      setCfBusy(false);
    }
  };

  const serverStatus = unifiedStatus?.googleGemini || null;
  const cfStatus = unifiedStatus?.cloudflare || null;
  const badge =
    VALIDATION_BADGE_MAP[
      serverStatus?.validationStatus || "key_authenticated"
    ];
  const activeImageInstanceId =
    imageFileSettings.imageGenInstanceId ||
    (imageFileSettings.imageGenProvider === "google_gemini"
      ? "gemini"
      : imageFileSettings.imageGenProvider);
  const selectedImageInstance = universalInstances.find(
    (p) => p.instanceId === activeImageInstanceId
  );
  const imageCapableInstances = universalInstances.filter(
    (p) => p.enabled && p.capabilities.image_generation
  );
  const visionCapableInstances = universalInstances.filter(
    (p) => p.enabled && p.capabilities.vision
  );
  const docCapableInstances = universalInstances.filter(
    (p) => p.enabled && (p.capabilities.document_analysis || p.capabilities.chat)
  );
  const modelsForSelectedProvider = getImageModelsForProvider(
    imageFileSettings.imageGenProvider,
    selectedImageInstance
      ? getMergedModelsForInstance(uid, selectedImageInstance)
      : undefined
  );
  const selectedModelSpec =
    modelsForSelectedProvider.find(
      (m) => m.id === imageFileSettings.imageGenModelId
    ) ||
    findImageModelSpec(imageFileSettings.imageGenModelId) ||
    modelsForSelectedProvider[0];

  return (
    <div className="space-y-4">
      {/* Default AI Image Generation Provider & Model Selection */}
      <div className="rounded-2xl border border-sky-400/25 bg-[#081326] p-4 space-y-3.5">
        <div>
          <h2 className="font-display text-sm font-semibold text-white">
            Default Image Generation Engine
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Defaults to Cloudflare FLUX.1 Schnell (10,000 free Neurons/day). Switch anytime to Gemini, OpenRouter, OpenAI, Together, Hugging Face, Pollinations, or Custom HTTPS.
          </p>
        </div>

        <div>
          <label
            htmlFor="default-image-provider-select"
            className="block text-xs font-medium text-slate-300 mb-1.5"
          >
            Default Provider
          </label>
          <select
            id="default-image-provider-select"
            value={activeImageInstanceId}
            onChange={(e) => handleSelectImageInstance(e.target.value)}
            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
          >
            {imageCapableInstances.length > 0 ? (
              imageCapableInstances.map((inst) => (
                <option key={inst.instanceId} value={inst.instanceId}>
                  {inst.displayName}
                  {inst.providerType === "cloudflare" ? " (Verified Free)" : ""}
                </option>
              ))
            ) : (
              <>
                <option value="cloudflare">Cloudflare Workers AI (Free Tier)</option>
                <option value="gemini">Google Gemini Image</option>
              </>
            )}
          </select>
        </div>

        <div>
          <label
            htmlFor="default-image-model-select"
            className="block text-xs font-medium text-slate-300 mb-1.5"
          >
            Default Model
          </label>
          <select
            id="default-image-model-select"
            value={selectedModelSpec?.id || imageFileSettings.imageGenModelId}
            onChange={(e) =>
              updateRoutingPref({
                imageGenModelId: e.target.value,
                userCustomizedImageDefault: true,
              })
            }
            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
          >
            {modelsForSelectedProvider.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName}
                {m.recommended ? " (Recommended)" : ""}
              </option>
            ))}
          </select>
          {selectedModelSpec && (
            <p className="mt-1.5 text-[11px] text-slate-400 leading-relaxed">
              {selectedModelSpec.pricingNote} ·{" "}
              {selectedModelSpec.capabilities.imageToImage
                ? "Supports Text-to-Image & Reference Edit"
                : "Text-to-Image only"}
            </p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label
              htmlFor="default-image-quality"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              Quality Preset
            </label>
            <select
              id="default-image-quality"
              value={imageFileSettings.imageGenQuality}
              onChange={(e) =>
                updateRoutingPref({
                  imageGenQuality: e.target.value as ImageQualityTier,
                })
              }
              className="min-h-[42px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
            >
              <option value="fast">Fast</option>
              <option value="balanced">Balanced</option>
              <option value="high">High (2K / Max Steps)</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="default-image-ratio"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              Aspect Ratio
            </label>
            <select
              id="default-image-ratio"
              value={imageFileSettings.defaultAspectRatio}
              onChange={(e) =>
                updateRoutingPref({
                  defaultAspectRatio: e.target.value as ImageAspectRatio,
                })
              }
              className="min-h-[42px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
            >
              <option value="1:1">1:1 Square</option>
              <option value="4:3">4:3 Landscape</option>
              <option value="3:4">3:4 Portrait</option>
              <option value="16:9">16:9 Widescreen</option>
              <option value="9:16">9:16 Story</option>
            </select>
          </div>
        </div>

        <label className="flex items-start justify-between gap-3 rounded-xl border border-white/8 bg-[#040B18] px-3 py-2.5 cursor-pointer">
          <div className="min-w-0">
            <span className="block text-xs font-medium text-slate-200">
              Allow explicit failover on transient worker error
            </span>
            <span className="block text-[11px] text-slate-400">
              Off by default. Daily free-tier limit (429) never falls back silently to paid Gemini.
            </span>
          </div>
          <input
            type="checkbox"
            checked={imageFileSettings.allowExplicitImageFallback}
            onChange={(e) =>
              updateRoutingPref({
                allowExplicitImageFallback: e.target.checked,
              })
            }
            className="mt-1 h-4 w-4 shrink-0 accent-sky-400"
          />
        </label>
      </div>

      {/* Cloudflare Workers AI Configuration */}
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Cloud className="h-4 w-4 text-sky-400 shrink-0" />
              <h3 className="font-display text-sm font-semibold text-white">
                Cloudflare Workers AI Setup
              </h3>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              {cfStatus?.freeTierNote ||
                "Free tier includes 10,000 Neurons/day (resets daily at 00:00 UTC)."}
            </p>
          </div>
          <span
            className={`shrink-0 rounded-lg border px-2 py-0.5 text-[10px] font-semibold ${
              cfStatus?.serverConfigured || cfStatus?.hasByokToken
                ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-200"
                : "border-white/15 bg-white/5 text-slate-300"
            }`}
          >
            {cfStatus?.serverConfigured
              ? "Server Proxy Ready"
              : cfStatus?.hasByokToken
                ? "BYOK Keystore"
                : "Needs Setup"}
          </span>
        </div>

        {cfFeedback && (
          <div
            className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
              cfFeedback.ok
                ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                : "border-rose-400/30 bg-rose-500/10 text-rose-200"
            }`}
          >
            {cfFeedback.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <span className="break-words">{cfFeedback.text}</span>
          </div>
        )}

        <div>
          <label
            htmlFor="cf-auth-mode"
            className="block text-xs font-medium text-slate-300 mb-1.5"
          >
            Authentication Mode
          </label>
          <select
            id="cf-auth-mode"
            value={imageFileSettings.cloudflareAuthMode}
            onChange={(e) =>
              updateRoutingPref({
                cloudflareAuthMode: e.target.value as CloudflareAuthMode,
              })
            }
            className="min-h-[42px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
          >
            <option value="server_proxy">Server-Managed Proxy (Recommended)</option>
            <option value="byok_keystore">BYOK Account ID &amp; Token (Android Keystore)</option>
            <option value="custom_worker">Custom HTTPS Cloudflare Worker Endpoint</option>
          </select>
        </div>

        {imageFileSettings.cloudflareAuthMode === "byok_keystore" && (
          <div className="space-y-2.5 rounded-xl border border-white/8 bg-[#040B18] p-3">
            <div>
              <label
                htmlFor="cf-account-id"
                className="block text-[11px] font-medium text-slate-300 mb-1"
              >
                Cloudflare Account ID
              </label>
              <input
                id="cf-account-id"
                type="text"
                autoComplete="off"
                value={cfAccountIdInput}
                onChange={(e) => setCfAccountIdInput(e.target.value)}
                placeholder="32-character hex Account ID"
                className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[#081326] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="cf-api-token"
                  className="text-[11px] font-medium text-slate-300"
                >
                  Workers AI API Token (Encrypted in Keystore)
                </label>
                {cfStatus?.hasByokToken && (
                  <span className="font-mono text-[10px] text-emerald-300">
                    Saved: {cfStatus.maskedByokToken}
                  </span>
                )}
              </div>
              <input
                id="cf-api-token"
                type="password"
                autoComplete="off"
                value={cfTokenInput}
                onChange={(e) => setCfTokenInput(e.target.value)}
                placeholder={
                  cfStatus?.hasByokToken
                    ? "Enter new token to replace stored token"
                    : "Paste Cloudflare API Token (Workers AI:Read/Edit)"
                }
                className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[#081326] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
              <p className="mt-1 flex items-center gap-1 text-[10px] text-slate-400">
                <ShieldCheck className="h-3 w-3 text-sky-300 shrink-0" />
                <span>
                  Stored inside Android Keystore &quot;cloudflare&quot; namespace; never backed up or logged.
                </span>
              </p>
            </div>

            {cfStatus?.hasByokToken && (
              <button
                type="button"
                disabled={cfBusy}
                onClick={() => void handleClearCfToken()}
                className="min-h-[36px] w-full rounded-xl border border-rose-400/25 bg-rose-500/10 text-[11px] font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
              >
                Remove Stored Cloudflare Token
              </button>
            )}
          </div>
        )}

        {imageFileSettings.cloudflareAuthMode === "custom_worker" && (
          <div className="rounded-xl border border-white/8 bg-[#040B18] p-3">
            <label
              htmlFor="cf-worker-url"
              className="block text-[11px] font-medium text-slate-300 mb-1"
            >
              Custom HTTPS Cloudflare Worker URL
            </label>
            <input
              id="cf-worker-url"
              type="url"
              value={cfWorkerUrlInput}
              onChange={(e) => setCfWorkerUrlInput(e.target.value)}
              placeholder="https://my-image-worker.example.workers.dev"
              className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[#081326] px-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
            />
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={cfBusy}
            onClick={() => void handleSaveCloudflareSettings()}
            className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-medium text-slate-100 hover:bg-white/10 disabled:opacity-50"
          >
            <KeyRound className="h-3.5 w-3.5 text-sky-300" />
            <span>Save Settings</span>
          </button>

          <button
            type="button"
            disabled={cfBusy}
            onClick={() => void handleTestCloudflare()}
            className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
          >
            {cfBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>Test Cloudflare</span>
          </button>
        </div>
      </div>

      {/* Multimodal Analysis Routing */}
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3.5">
        <div>
          <h2 className="font-display text-sm font-semibold text-white">
            Image &amp; Document Analysis Routing
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Attachments are processed on device and routed to compatible vision or document providers.
          </p>
        </div>

        <div>
          <label
            htmlFor="vision-provider-select"
            className="block text-xs font-medium text-slate-300 mb-1.5"
          >
            Image / Vision Analysis Provider
          </label>
          <select
            id="vision-provider-select"
            value={imageFileSettings.visionProviderPreference}
            onChange={(e) =>
              updateRoutingPref({
                visionProviderPreference: e.target.value as
                  | "active_chat"
                  | ProviderId
                  | string,
              })
            }
            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
          >
            <option value="active_chat">Follow Active Chat Provider</option>
            {visionCapableInstances.length > 0 ? (
              visionCapableInstances.map((inst) => (
                <option key={inst.instanceId} value={inst.instanceId}>
                  {inst.displayName} (Vision)
                </option>
              ))
            ) : (
              <>
                <option value="gemini">Google Gemini (Vision)</option>
                <option value="openai">OpenAI (Vision)</option>
                <option value="groq">Groq (Vision Models)</option>
              </>
            )}
          </select>
        </div>

        <div>
          <label
            htmlFor="doc-provider-select"
            className="block text-xs font-medium text-slate-300 mb-1.5"
          >
            PDF &amp; Document Analysis Provider
          </label>
          <select
            id="doc-provider-select"
            value={imageFileSettings.documentProviderPreference}
            onChange={(e) =>
              updateRoutingPref({
                documentProviderPreference: e.target.value as
                  | "active_chat"
                  | ProviderId
                  | string,
              })
            }
            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
          >
            <option value="active_chat">Follow Active Chat Provider</option>
            {docCapableInstances.length > 0 ? (
              docCapableInstances.map((inst) => (
                <option key={inst.instanceId} value={inst.instanceId}>
                  {inst.displayName}
                  {inst.providerType === "gemini" || inst.providerType === "anthropic"
                    ? " (Native PDF + Text)"
                    : " (Extracted Text/Code)"}
                </option>
              ))
            ) : (
              <>
                <option value="gemini">Google Gemini (Native PDF + Text)</option>
                <option value="openai">OpenAI (Extracted Text/Code Files)</option>
                <option value="groq">Groq (Extracted Text/Code Files)</option>
              </>
            )}
          </select>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-[#040B18] px-3 py-2.5 text-xs">
          <div className="min-w-0">
            <p className="font-medium text-slate-200">
              Persistent Local Generated Media Cache
            </p>
            <p className="text-slate-400">
              {tempUsageLabel || "0 cached images"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              void clearTempMediaItems(uid).then(() => refresh());
            }}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 text-xs font-medium text-slate-200 hover:bg-white/10"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear Cache</span>
          </button>
        </div>
      </div>

      {/* Server-Managed Gemini Image Generation */}
      <div className="space-y-3">
        <div className="px-1">
          <h2 className="font-display text-base font-semibold text-white">
            Gemini Image Engine (Nano Banana)
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Handled on the server using Gemini Interactions API with multi-turn editing and verified Nano Banana model selection.
          </p>
        </div>

        {feedback && (
          <div
            className={`flex items-start gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
              feedback.ok
                ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                : "border-rose-400/30 bg-rose-500/10 text-rose-200"
            }`}
          >
            {feedback.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <span className="break-words">{feedback.text}</span>
          </div>
        )}

        {loading && !serverStatus ? (
          <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-[#081326] p-4 text-xs text-slate-300">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            <span>Checking server Gemini Image status...</span>
          </div>
        ) : (
          <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <ImageIcon className="h-4 w-4 text-sky-400 shrink-0" />
                  <h3 className="font-display text-sm font-semibold text-white">
                    Google Gemini Image Engine
                  </h3>
                </div>

                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center rounded-lg border px-2 py-0.5 text-[10px] font-semibold ${badge.tone}`}
                  >
                    {badge.label}
                  </span>
                </div>

                <p className="mt-1.5 text-xs text-slate-400 break-words">
                  {serverStatus?.lastStatusMessage}
                </p>

                {serverStatus &&
                  serverStatus.discoveredImageModels.length > 0 && (
                    <p className="mt-1 text-[11px] font-mono text-sky-300/90 break-words">
                      Image models:{" "}
                      {serverStatus.discoveredImageModels
                        .slice(0, 3)
                        .join(", ")}
                    </p>
                  )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#040B18] px-3 py-2 text-xs">
              <span className="text-slate-400">Access</span>
              <span className="font-mono text-slate-200">Server-Managed</span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleVerifyModels()}
                className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-45"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>Verify Models</span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => setPaidTestOpen(true)}
                className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-45"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Test Gen</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Paid Real Generation Test Confirmation Dialog */}
      {paidTestOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-[380px] rounded-3xl border border-amber-400/30 bg-[#0A152B] p-5 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-300 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-display text-sm font-semibold text-white">
                  Confirm Real Image Generation Test
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                  Running a live generation test sends a real Gemini image
                  generation request from the server and{" "}
                  <strong>may incur API billing or consume quota</strong>.
                </p>
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPaidTestOpen(false)}
                className="min-h-[42px] flex-1 rounded-xl border border-white/15 bg-white/5 text-xs font-medium text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmPaidTest()}
                className="min-h-[42px] flex-1 rounded-xl bg-sky-500 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                Run Test (Paid)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


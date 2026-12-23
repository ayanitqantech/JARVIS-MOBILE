import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { VERIFIED_FREE_IMAGE_DEFAULT } from "../../constants/jarvisDefaults";
import {
  findImageModelSpec,
  getDefaultImageModelForProvider,
  getImageModelsForProvider,
} from "../../services/image/imageModelRegistry";
import {
  fetchUnifiedImageStatus,
  runPaidServerImageGenTest,
  saveCloudflareConfig,
  testCloudflareConnection,
  verifyServerImageGenModels,
  type UnifiedImageProviderStatus,
} from "../../services/imageGenService";
import {
  getCapabilityDefaults,
  getImageFileSettings,
  saveImageFileSettings,
} from "../../services/localAccountStore";
import { isGatewayProviderType } from "../../services/providers/officialKeyLinks";
import { getMergedModelsForInstance } from "../../services/providers/universalModelRegistry";
import {
  ensureUniversalProvidersInitialized,
  setCapabilityDefaultBinding,
} from "../../services/providers/universalProviderService";
import { isAutoModelSelection } from "../../services/routing/dynamicModelRouter";
import {
  clearTempMediaItems,
  formatBytesCompact,
  getStorageUsageReport,
} from "../../services/storageBudgetService";
import type {
  CapabilityDefaultBinding,
  CloudflareAuthMode,
  ImageAspectRatio,
  ImageFileSettings,
  ImageProviderId,
  ImageQualityTier,
  ImageSlotValidationStatus,
  ProviderId,
  UniversalProviderInstance,
} from "../../types/jarvis";
import {
  UI_ALERT_ERR,
  UI_ALERT_OK,
  UI_ALERT_WARN,
  UI_BTN_ACCENT_SOFT,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_CARD,
  UI_DIALOG,
  UI_INPUT_SM,
  UI_INSET,
  UI_LABEL,
  UI_SELECT,
  UI_SELECT_SM,
} from "./uiTokens";

interface ImageFileSettingsPanelProps {
  uid: string;
  onSettingsChanged?: (next: ImageFileSettings) => void;
  onOpenAiProviders?: () => void;
}

const VALIDATION_BADGE_MAP: Record<
  ImageSlotValidationStatus,
  { label: string; tone: string }
> = {
  missing_key: {
    label: "Not Configured",
    tone: "border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-white/15 dark:bg-white/6 dark:text-zinc-400",
  },
  key_authenticated: {
    label: "Server Ready",
    tone: "border-[var(--jarvis-accent)]/30 bg-[var(--jarvis-accent-soft)] text-[var(--jarvis-accent-text)]",
  },
  image_model_available: {
    label: "Image Model Available",
    tone: "border-[var(--jarvis-accent)]/30 bg-[var(--jarvis-accent-soft)] text-[var(--jarvis-accent-text)]",
  },
  generation_tested: {
    label: "Generation Tested",
    tone: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200",
  },
  auth_error: {
    label: "Authentication Error",
    tone: "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200",
  },
  billing_required: {
    label: "Billing Required",
    tone: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-200",
  },
  quota_exhausted: {
    label: "Quota Exhausted",
    tone: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-200",
  },
  temporarily_unavailable: {
    label: "Temporarily Unavailable",
    tone: "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200",
  },
};

export function ImageFileSettingsPanel({
  uid,
  onSettingsChanged,
  onOpenAiProviders,
}: ImageFileSettingsPanelProps) {
  const [imageFileSettings, setImageFileSettings] = useState<ImageFileSettings>(
    () => getImageFileSettings(uid)
  );
  const [imageBinding, setImageBinding] = useState<CapabilityDefaultBinding>(
    () => getCapabilityDefaults(uid).image_generation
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

  // Cloudflare non-secret routing prefs (API token managed in AI Providers & Models)
  const [cfAccountIdInput, setCfAccountIdInput] = useState(
    () => getImageFileSettings(uid).cloudflareAccountId
  );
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
      setImageBinding(getCapabilityDefaults(uid).image_generation);
      setUniversalInstances(
        Array.from(new Map(instances.map((p) => [p.instanceId, p])).values())
      );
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
    setImageBinding(getCapabilityDefaults(uid).image_generation);
    setCfAccountIdInput(loaded.cloudflareAccountId);
    setCfWorkerUrlInput(loaded.cloudflareWorkerUrl);
    void refresh();
  }, [uid, refresh]);

  const updateRoutingPref = (patch: Partial<ImageFileSettings>) => {
    const next = saveImageFileSettings(uid, patch);
    setImageFileSettings(next);
    setImageBinding(getCapabilityDefaults(uid).image_generation);
    onSettingsChanged?.(next);
  };

  const handleRestoreFreeImageDefault = async () => {
    setFeedback(null);
    const updatedCaps = await setCapabilityDefaultBinding(uid, "image_generation", {
      providerInstanceId: VERIFIED_FREE_IMAGE_DEFAULT.instanceId,
      modelId: "",
      allowFallback: false,
      strictFreeOnly: true,
    });
    setImageBinding(updatedCaps.image_generation);
    updateRoutingPref({
      imageGenProvider: VERIFIED_FREE_IMAGE_DEFAULT.providerId,
      imageGenInstanceId: VERIFIED_FREE_IMAGE_DEFAULT.instanceId,
      imageGenModelId: "",
      allowExplicitImageFallback: false,
      strictFreeImageProtection: true,
      userCustomizedImageDefault: false,
    });
    setFeedback({
      ok: true,
      text: "Restored verified free-tier Cloudflare Workers AI image default.",
    });
  };

  const handleToggleStrictFreeImageGuard = async (enabled: boolean) => {
    const current = getCapabilityDefaults(uid).image_generation;
    const updatedCaps = await setCapabilityDefaultBinding(uid, "image_generation", {
      ...current,
      strictFreeOnly: enabled,
    });
    setImageBinding(updatedCaps.image_generation);
    updateRoutingPref({ strictFreeImageProtection: enabled });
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
        workerUrl: cfWorkerUrlInput,
      });
      const updated = getImageFileSettings(uid);
      setImageFileSettings(updated);
      onSettingsChanged?.(updated);
      setCfFeedback({
        ok: true,
        text: res.hasToken
          ? `Cloudflare routing saved. Active key slot verified (${res.maskedToken}).`
          : "Cloudflare routing settings saved.",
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
  const isStrictFreeGuardEnabled = Boolean(
    imageBinding.strictFreeOnly ?? imageFileSettings.strictFreeImageProtection ?? true
  );
  const isVerifiedFreeImageActive =
    activeImageInstanceId === VERIFIED_FREE_IMAGE_DEFAULT.instanceId &&
    isStrictFreeGuardEnabled;
  const imageCapableInstances = universalInstances.filter(
    (p) =>
      p.enabled &&
      p.providerType !== "elevenlabs" &&
      p.capabilities.image_generation
  );
  const visionCapableInstances = universalInstances.filter(
    (p) =>
      p.enabled && p.providerType !== "elevenlabs" && p.capabilities.vision
  );
  const docCapableInstances = universalInstances.filter(
    (p) =>
      p.enabled &&
      p.providerType !== "elevenlabs" &&
      (p.capabilities.document_analysis || p.capabilities.chat)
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
      <div className={`${UI_CARD} space-y-3.5`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-white">
              Default Image Generation Engine
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              {isVerifiedFreeImageActive
                ? "Verified Free Image Default active (Cloudflare Workers AI · Auto free-tier selection)."
                : `Active: ${selectedImageInstance?.displayName || activeImageInstanceId} · ${
                    selectedImageInstance &&
                    isGatewayProviderType(selectedImageInstance.providerType)
                      ? isAutoModelSelection(imageFileSettings.imageGenModelId)
                        ? "Auto (Recommended)"
                        : imageFileSettings.imageGenModelId
                      : "Automatic model handling"
                  }`}
            </p>
          </div>
          {!isVerifiedFreeImageActive && (
            <button
              type="button"
              onClick={() => void handleRestoreFreeImageDefault()}
              className={`${UI_BTN_ACCENT_SOFT} min-h-[38px] shrink-0 whitespace-nowrap`}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Restore Free</span>
            </button>
          )}
        </div>

        <div>
          <label
            htmlFor="default-image-provider-select"
            className={`${UI_LABEL} mb-1.5`}
          >
            Default Provider
          </label>
          <select
            id="default-image-provider-select"
            value={activeImageInstanceId}
            onChange={(e) => handleSelectImageInstance(e.target.value)}
            className={UI_SELECT}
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

        {selectedImageInstance &&
        isGatewayProviderType(selectedImageInstance.providerType) ? (
          <div>
            <label
              htmlFor="default-image-model-select"
              className={`${UI_LABEL} mb-1.5`}
            >
              Gateway Image Model
            </label>
            <select
              id="default-image-model-select"
              value={imageFileSettings.imageGenModelId || ""}
              onChange={(e) =>
                updateRoutingPref({
                  imageGenModelId: e.target.value,
                  userCustomizedImageDefault: Boolean(e.target.value),
                })
              }
              className={UI_SELECT}
            >
              <option value="">Auto (Recommended)</option>
              {modelsForSelectedProvider.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                  {m.recommended ? " (Recommended)" : ""}
                </option>
              ))}
            </select>
            {selectedModelSpec && imageFileSettings.imageGenModelId && (
              <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                {selectedModelSpec.pricingNote} ·{" "}
                {selectedModelSpec.capabilities.imageToImage
                  ? "Supports Text-to-Image & Reference Edit"
                  : "Text-to-Image only"}
              </p>
            )}
          </div>
        ) : (
          <div className={`${UI_INSET} px-3 py-2.5 text-[11px] text-zinc-500 dark:text-zinc-400`}>
            Automatic model handling — available image models are discovered and selected dynamically.
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label htmlFor="default-image-quality" className={`${UI_LABEL} mb-1.5`}>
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
              className={UI_SELECT_SM}
            >
              <option value="fast">Fast</option>
              <option value="balanced">Balanced</option>
              <option value="high">High (2K / Max Steps)</option>
            </select>
          </div>

          <div>
            <label htmlFor="default-image-ratio" className={`${UI_LABEL} mb-1.5`}>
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
              className={UI_SELECT_SM}
            >
              <option value="1:1">1:1 Square</option>
              <option value="4:3">4:3 Landscape</option>
              <option value="3:4">3:4 Portrait</option>
              <option value="16:9">16:9 Widescreen</option>
              <option value="9:16">9:16 Story</option>
            </select>
          </div>
        </div>

        <label className={`flex items-start justify-between gap-3 ${UI_INSET} px-3 py-2.5 cursor-pointer`}>
          <div className="min-w-0">
            <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-200">
              Strict Free-Tier Image Guard
            </span>
            <span className="block text-[11px] text-zinc-500 dark:text-zinc-400">
              Blocks silent fallback to paid models when daily free quota (429) is reached.
            </span>
          </div>
          <input
            type="checkbox"
            checked={isStrictFreeGuardEnabled}
            onChange={(e) =>
              void handleToggleStrictFreeImageGuard(e.target.checked)
            }
            className="mt-1 h-4 w-4 shrink-0 accent-[var(--jarvis-accent)]"
          />
        </label>

        <label className={`flex items-start justify-between gap-3 ${UI_INSET} px-3 py-2.5 cursor-pointer`}>
          <div className="min-w-0">
            <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-200">
              Allow explicit failover on transient worker error
            </span>
            <span className="block text-[11px] text-zinc-500 dark:text-zinc-400">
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
            className="mt-1 h-4 w-4 shrink-0 accent-[var(--jarvis-accent)]"
          />
        </label>
      </div>

      {/* Cloudflare Workers AI Configuration */}
      <div className={`${UI_CARD} space-y-3`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Cloud className="h-4 w-4 text-[var(--jarvis-accent)] shrink-0" />
              <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-white">
                Cloudflare Workers AI Setup
              </h3>
            </div>
            <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              {cfStatus?.freeTierNote ||
                "Free tier includes 10,000 Neurons/day (resets daily at 00:00 UTC)."}
            </p>
          </div>
          <span
            className={`shrink-0 rounded-lg border px-2 py-0.5 text-[10px] font-semibold ${
              cfStatus?.serverConfigured || cfStatus?.hasByokToken
                ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200"
                : "border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-white/15 dark:bg-white/6 dark:text-zinc-300"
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
              cfFeedback.ok ? UI_ALERT_OK : UI_ALERT_ERR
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
          <label htmlFor="cf-auth-mode" className={`${UI_LABEL} mb-1.5`}>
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
            className={UI_SELECT_SM}
          >
            <option value="server_proxy">Optional Backend Proxy (Cloudflare)</option>
            <option value="byok_keystore">BYOK Account ID &amp; Token (Device Secure Storage)</option>
            <option value="custom_worker">Custom HTTPS Cloudflare Worker Endpoint</option>
          </select>
        </div>

        {imageFileSettings.cloudflareAuthMode === "byok_keystore" && (
          <div className={`space-y-2.5 ${UI_INSET} p-3`}>
            <div>
              <label htmlFor="cf-account-id" className="block text-[11px] font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                Cloudflare Account ID
              </label>
              <input
                id="cf-account-id"
                type="text"
                autoComplete="off"
                value={cfAccountIdInput}
                onChange={(e) => setCfAccountIdInput(e.target.value)}
                placeholder="32-character hex Account ID"
                className="min-h-[40px] w-full rounded-xl border border-zinc-200 bg-white px-3 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#171a22] dark:text-white dark:placeholder:text-zinc-500"
              />
            </div>

            <div className="rounded-xl border border-zinc-200 bg-white px-3 py-2.5 space-y-2 dark:border-white/8 dark:bg-[#171a22]">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-zinc-700 dark:text-zinc-300 font-medium">
                  Workers AI API Token
                </span>
                <span
                  className={`font-mono text-[11px] ${
                    cfStatus?.hasByokToken
                      ? "text-emerald-600 dark:text-emerald-300"
                      : "text-amber-600 dark:text-amber-300"
                  }`}
                >
                  {cfStatus?.hasByokToken
                    ? cfStatus.maskedByokToken
                    : "Not configured"}
                </span>
              </div>
              <p className="flex items-center gap-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                <ShieldCheck className="h-3 w-3 text-[var(--jarvis-accent)] shrink-0" />
                <span>
                  Managed centrally in AI Providers &amp; Models (encrypted on device).
                </span>
              </p>
              {onOpenAiProviders && (
                <button
                  type="button"
                  onClick={onOpenAiProviders}
                  className={`${UI_BTN_ACCENT_SOFT} min-h-[36px] w-full text-[11px] font-semibold`}
                >
                  Manage Key in AI Providers &amp; Models
                </button>
              )}
            </div>
          </div>
        )}

        {imageFileSettings.cloudflareAuthMode === "custom_worker" && (
          <div className={`${UI_INSET} p-3`}>
            <label htmlFor="cf-worker-url" className="block text-[11px] font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              Custom HTTPS Cloudflare Worker URL
            </label>
            <input
              id="cf-worker-url"
              type="url"
              value={cfWorkerUrlInput}
              onChange={(e) => setCfWorkerUrlInput(e.target.value)}
              placeholder="https://my-image-worker.example.workers.dev"
              className={UI_INPUT_SM}
            />
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={cfBusy}
            onClick={() => void handleSaveCloudflareSettings()}
            className={UI_BTN_SECONDARY}
          >
            <KeyRound className="h-3.5 w-3.5 text-[var(--jarvis-accent)]" />
            <span>Save Settings</span>
          </button>

          <button
            type="button"
            disabled={cfBusy}
            onClick={() => void handleTestCloudflare()}
            className={UI_BTN_ACCENT_SOFT}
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
      <div className={`${UI_CARD} space-y-3.5`}>
        <div>
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-white">
            Image &amp; Document Analysis Routing
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Attachments are processed on device and routed to compatible vision or document providers.
          </p>
        </div>

        <div>
          <label htmlFor="vision-provider-select" className={`${UI_LABEL} mb-1.5`}>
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
            className={`${UI_SELECT} text-sm`}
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
          <label htmlFor="doc-provider-select" className={`${UI_LABEL} mb-1.5`}>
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
            className={`${UI_SELECT} text-sm`}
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

        <div className={`flex items-center justify-between gap-3 ${UI_INSET} px-3 py-2.5 text-xs`}>
          <div className="min-w-0">
            <p className="font-medium text-zinc-800 dark:text-zinc-200">
              Persistent Local Generated Media Cache
            </p>
            <p className="text-zinc-500 dark:text-zinc-400">
              {tempUsageLabel || "0 cached images"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              void clearTempMediaItems(uid).then(() => refresh());
            }}
            className={`${UI_BTN_SECONDARY} min-h-[36px] shrink-0 px-2.5 rounded-lg`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear Cache</span>
          </button>
        </div>
      </div>

      {/* Direct BYOK Gemini Image Generation */}
      <div className="space-y-3">
        <div className="px-1">
          <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-white">
            Gemini Image Engine (Nano Banana)
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Uses your direct Google AI Studio Gemini API key configured in API Settings.
          </p>
        </div>

        {feedback && (
          <div
            className={`flex items-start gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
              feedback.ok ? UI_ALERT_OK : UI_ALERT_ERR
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
          <div className={`flex items-center gap-2 ${UI_CARD} text-xs text-zinc-600 dark:text-zinc-300`}>
            <Loader2 className="h-4 w-4 animate-spin text-[var(--jarvis-accent)]" />
            <span>Checking server Gemini Image status...</span>
          </div>
        ) : (
          <div className={`${UI_CARD} space-y-3`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <ImageIcon className="h-4 w-4 text-[var(--jarvis-accent)] shrink-0" />
                  <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-white">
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

                <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400 break-words">
                  {serverStatus?.lastStatusMessage}
                </p>

                {serverStatus &&
                  serverStatus.discoveredImageModels.length > 0 && (
                    <p className="mt-1 text-[11px] font-mono text-[var(--jarvis-accent-text)] break-words">
                      Image models:{" "}
                      {serverStatus.discoveredImageModels
                        .slice(0, 3)
                        .join(", ")}
                    </p>
                  )}
              </div>
            </div>

            <div className={`flex items-center justify-between gap-2 ${UI_INSET} px-3 py-2 text-xs`}>
              <span className="text-zinc-500 dark:text-zinc-400">Access</span>
              <span className="font-mono text-zinc-800 dark:text-zinc-200">
                Direct BYOK Key
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleVerifyModels()}
                className={UI_BTN_ACCENT_SOFT}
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
                className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-45 dark:border-emerald-400/25 dark:bg-emerald-500/10 dark:text-emerald-200 dark:hover:bg-emerald-500/20 transition-colors"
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 dark:bg-black/75 backdrop-blur-sm p-4"
        >
          <div className={`w-full max-w-[380px] ${UI_DIALOG} border-amber-300/60 dark:border-amber-400/30 space-y-4`}>
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-500 dark:text-amber-300 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-white">
                  Confirm Real Image Generation Test
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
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
                className={`${UI_BTN_SECONDARY} min-h-[42px] flex-1`}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmPaidTest()}
                className={`${UI_BTN_PRIMARY} min-h-[42px] flex-1`}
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


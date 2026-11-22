import {
  AlertTriangle,
  CheckCircle2,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  configureImageGenSlot,
  listImageGenSlots,
  removeImageGenSlotKey,
  testImageGenSlot,
} from "../../services/imageGenService";
import {
  getImageFileSettings,
  saveImageFileSettings,
} from "../../services/localAccountStore";
import {
  clearTempMediaItems,
  formatBytesCompact,
  getStorageUsageReport,
} from "../../services/storageBudgetService";
import type {
  ImageFileSettings,
  ImageGenSlotConfig,
  ImageGenSlotId,
  ProviderId,
} from "../../types/jarvis";

interface ImageFileSettingsPanelProps {
  uid: string;
}

export function ImageFileSettingsPanel({ uid }: ImageFileSettingsPanelProps) {
  const [imageFileSettings, setImageFileSettings] = useState<ImageFileSettings>(
    () => getImageFileSettings(uid)
  );
  const [slots, setSlots] = useState<ImageGenSlotConfig[]>([]);
  const [sharedWarning, setSharedWarning] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busySlotId, setBusySlotId] = useState<ImageGenSlotId | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [tempUsageLabel, setTempUsageLabel] = useState("");

  // Edit slot modal
  const [editingSlot, setEditingSlot] = useState<ImageGenSlotConfig | null>(
    null
  );
  const [draftKey, setDraftKey] = useState("");
  const [draftProjectHint, setDraftProjectHint] = useState("");
  const [modalSaving, setModalSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listImageGenSlots(uid);
      setSlots(res.slots);
      setSharedWarning(res.sharedProjectWarning);
      const usage = getStorageUsageReport(uid);
      setTempUsageLabel(
        `${usage.tempMediaCount} temp images (${formatBytesCompact(
          usage.tempMediaBytes
        )})`
      );
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    setImageFileSettings(getImageFileSettings(uid));
    void refresh();
  }, [uid, refresh]);

  const updateRoutingPref = (patch: Partial<ImageFileSettings>) => {
    const next = saveImageFileSettings(uid, patch);
    setImageFileSettings(next);
  };

  const handleToggleSlot = async (slot: ImageGenSlotConfig) => {
    setBusySlotId(slot.slotId);
    setFeedback(null);
    try {
      await configureImageGenSlot({
        uid,
        slotId: slot.slotId,
        enabled: !slot.enabled,
      });
      await refresh();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Failed to update slot.",
      });
    } finally {
      setBusySlotId(null);
    }
  };

  const handleTestSlot = async (slotId: ImageGenSlotId) => {
    setBusySlotId(slotId);
    setFeedback(null);
    try {
      const res = await testImageGenSlot(uid, slotId);
      setFeedback({
        ok: res.ok,
        text: res.ok ? `${res.message} (${res.latencyMs} ms)` : res.message,
      });
      await refresh();
    } finally {
      setBusySlotId(null);
    }
  };

  const openModal = (slot: ImageGenSlotConfig) => {
    setEditingSlot(slot);
    setDraftKey("");
    setDraftProjectHint(slot.projectHint);
    setModalError(null);
  };

  const handleSaveSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSlot || modalSaving) return;
    setModalSaving(true);
    setModalError(null);
    try {
      const res = await configureImageGenSlot({
        uid,
        slotId: editingSlot.slotId,
        apiKey: draftKey.trim() || undefined,
        projectHint: draftProjectHint,
      });
      setFeedback({ ok: true, text: res.message });
      setEditingSlot(null);
      setDraftKey("");
      await refresh();
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : "Unable to save image API key."
      );
    } finally {
      setModalSaving(false);
    }
  };

  const handleRemoveKey = async () => {
    if (!editingSlot || modalSaving) return;
    setModalSaving(true);
    try {
      await removeImageGenSlotKey(uid, editingSlot.slotId);
      setFeedback({
        ok: true,
        text: `Removed key for ${editingSlot.label}.`,
      });
      setEditingSlot(null);
      await refresh();
    } finally {
      setModalSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Multimodal Analysis Routing */}
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3.5">
        <div>
          <h2 className="font-display text-sm font-semibold text-white">
            Image &amp; Document Analysis Routing
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Attachments are processed locally on device and sent directly to compatible providers without intermediary file servers.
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
                  | ProviderId,
              })
            }
            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
          >
            <option value="active_chat">Follow Active Chat Provider</option>
            <option value="gemini">Google Gemini (Vision)</option>
            <option value="openai">OpenAI (Vision)</option>
            <option value="groq">Groq (Vision Models Only)</option>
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
                  | ProviderId,
              })
            }
            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
          >
            <option value="active_chat">Follow Active Chat Provider</option>
            <option value="gemini">Google Gemini (Native PDF + Text)</option>
            <option value="openai">OpenAI (Extracted Text/Code Files)</option>
            <option value="groq">Groq (Extracted Text/Code Files)</option>
          </select>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-[#040B18] px-3 py-2.5 text-xs">
          <div className="min-w-0">
            <p className="font-medium text-slate-200">Temporary Generated Media Cache</p>
            <p className="text-slate-400">{tempUsageLabel || "0 temp images"}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              clearTempMediaItems(uid);
              void refresh();
            }}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 text-xs font-medium text-slate-200 hover:bg-white/10"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear Cache</span>
          </button>
        </div>
      </div>

      {/* 3-Slot Gemini Image Generation Manager */}
      <div className="space-y-3">
        <div className="px-1">
          <h2 className="font-display text-base font-semibold text-white">
            Gemini Image Generation APIs (3-Slot Pool)
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Automatic slot failover triggers strictly on retryable 429 rate-limit/quota errors across enabled slots.
          </p>
        </div>

        {sharedWarning && (
          <div className="flex items-start gap-2.5 rounded-2xl border border-amber-400/30 bg-amber-500/10 p-3.5 text-xs text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-300" />
            <p className="leading-relaxed">{sharedWarning}</p>
          </div>
        )}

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

        {loading && slots.length === 0 ? (
          <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-[#081326] p-4 text-xs text-slate-300">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            <span>Loading Gemini Image slots...</span>
          </div>
        ) : (
          <div className="space-y-3">
            {slots.map((slot, index) => {
              const isBusy = busySlotId === slot.slotId;
              return (
                <div
                  key={slot.slotId}
                  className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <ImageIcon className="h-4 w-4 text-sky-400 shrink-0" />
                        <h3 className="font-display text-sm font-semibold text-white">
                          Slot {index + 1}: {slot.label}
                        </h3>
                      </div>
                      <p className="mt-1 text-xs text-slate-400">
                        {slot.lastStatusMessage}
                      </p>
                      {slot.projectHint && (
                        <p className="mt-1 text-[11px] font-mono text-sky-300/90">
                          Project label: {slot.projectHint}
                        </p>
                      )}
                      {slot.lastError && slot.quotaStatus !== "ready" && (
                        <p className="mt-1 text-[11px] text-rose-300 break-words">
                          Last error: {slot.lastError}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleToggleSlot(slot)}
                      className={`min-h-[36px] shrink-0 rounded-xl px-3 text-xs font-semibold transition-colors ${
                        slot.enabled
                          ? "border border-emerald-400/30 bg-emerald-500/15 text-emerald-200"
                          : "border border-white/15 bg-white/5 text-slate-400"
                      }`}
                    >
                      {slot.enabled ? "Enabled" : "Disabled"}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#040B18] px-3 py-2 text-xs">
                    <span className="text-slate-400">API Key</span>
                    <span className="font-mono text-slate-200 truncate">
                      {slot.hasApiKey
                        ? `${slot.maskedKey} (${
                            slot.storageMode === "android_keystore"
                              ? "Keystore"
                              : "Session"
                          })`
                        : "Not configured"}
                    </span>
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => openModal(slot)}
                      className="min-h-[40px] flex-1 rounded-xl border border-white/12 bg-white/5 px-3 text-xs font-medium text-slate-100 hover:bg-white/10"
                    >
                      Configure
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || !slot.hasApiKey}
                      onClick={() => void handleTestSlot(slot.slotId)}
                      className="flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-45"
                    >
                      {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      <span>Verify Key</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Configure Image Slot Modal */}
      {editingSlot && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm p-4 pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <form
            onSubmit={handleSaveSlot}
            className="w-full max-w-[400px] rounded-3xl border border-white/15 bg-[#0A152B] p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="font-display text-base font-semibold text-white truncate">
                  {editingSlot.label}
                </h2>
                <p className="text-xs text-slate-400">
                  {editingSlot.hasApiKey
                    ? `Current: ${editingSlot.maskedKey}`
                    : "No API key configured"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSlot(null)}
                aria-label="Close slot modal"
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 break-words">
                {modalError}
              </div>
            )}

            <div>
              <label
                htmlFor="slot-api-key"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                <span className="inline-flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5 text-sky-400" />
                  <span>
                    {editingSlot.hasApiKey ? "Replace Gemini API Key" : "Gemini API Key"}
                  </span>
                </span>
              </label>
              <input
                id="slot-api-key"
                type="password"
                autoComplete="off"
                value={draftKey}
                onChange={(e) => setDraftKey(e.target.value)}
                placeholder="AIza..."
                className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="slot-project-hint"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Google Cloud Project Label (optional, for quota pool tracking)
              </label>
              <input
                id="slot-project-hint"
                type="text"
                value={draftProjectHint}
                onChange={(e) => setDraftProjectHint(e.target.value)}
                placeholder="e.g., personal-project-a"
                className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
            </div>

            <div className="flex flex-col gap-2">
              <button
                type="submit"
                disabled={modalSaving}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-sky-500 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60"
              >
                {modalSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{modalSaving ? "Verifying..." : "Save Slot"}</span>
              </button>

              {editingSlot.hasApiKey && (
                <button
                  type="button"
                  disabled={modalSaving}
                  onClick={() => void handleRemoveKey()}
                  className="min-h-[44px] w-full rounded-xl border border-rose-400/30 bg-rose-500/10 text-xs font-medium text-rose-200 hover:bg-rose-500/20"
                >
                  Remove Slot Key
                </button>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

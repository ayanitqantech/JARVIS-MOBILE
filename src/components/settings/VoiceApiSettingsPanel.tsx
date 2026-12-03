import {
  CheckCircle2,
  Loader2,
  Play,
  Square,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { VOICE_PROFILES } from "../../constants/jarvisDefaults";
import {
  getCapabilityDefaults,
  getVoiceApiSettings,
  saveVoiceApiSettings,
} from "../../services/localAccountStore";
import { selectDefaultModelForCapability } from "../../services/providers/universalModelRegistry";
import {
  ensureUniversalProvidersInitialized,
  setCapabilityDefaultBinding,
} from "../../services/providers/universalProviderService";
import {
  configureVoiceProviderKey,
  listVoiceProviders,
  removeVoiceProviderKey,
  testVoiceProviderConnection,
} from "../../services/voice/voiceProviders";
import { unlockAudioPlayback } from "../../services/voiceService";
import type {
  AssistantSettings,
  PublicVoiceProviderView,
  UniversalProviderInstance,
  VoiceApiSettings,
  VoiceProfile,
  VoiceProviderId,
} from "../../types/jarvis";

interface VoiceApiSettingsPanelProps {
  uid: string;
  settings: AssistantSettings;
  isSpeaking: boolean;
  voiceError: string | null;
  onUpdateSettings: (patch: Partial<AssistantSettings>) => void;
  onPreviewVoice: (profile: VoiceProfile, voiceApiSettings: VoiceApiSettings) => void;
  onStopSpeaking: () => void;
  onVoiceSettingsChanged: (next: VoiceApiSettings) => void;
}

export function VoiceApiSettingsPanel({
  uid,
  settings,
  isSpeaking,
  voiceError,
  onUpdateSettings,
  onPreviewVoice,
  onStopSpeaking,
  onVoiceSettingsChanged,
}: VoiceApiSettingsPanelProps) {
  const [voiceSettings, setVoiceSettings] = useState<VoiceApiSettings>(() =>
    getVoiceApiSettings(uid)
  );
  const [providers, setProviders] = useState<PublicVoiceProviderView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<VoiceProviderId | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  // Key modal
  const [editingProvider, setEditingProvider] =
    useState<PublicVoiceProviderView | null>(null);
  const [draftKey, setDraftKey] = useState("");
  const [modalSaving, setModalSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [sttProviderId, setSttProviderId] = useState<string>(
    () => getCapabilityDefaults(uid).stt.providerInstanceId
  );
  const [sttCapableInstances, setSttCapableInstances] = useState<
    UniversalProviderInstance[]
  >([]);

  const refreshProviders = useCallback(async () => {
    setLoading(true);
    try {
      const [list, universal] = await Promise.all([
        listVoiceProviders(uid),
        ensureUniversalProvidersInitialized(uid),
      ]);
      setProviders(list);
      setSttCapableInstances(
        universal.filter((p) => p.enabled && p.capabilities.stt)
      );
      setSttProviderId(getCapabilityDefaults(uid).stt.providerInstanceId);
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    setVoiceSettings(getVoiceApiSettings(uid));
    void refreshProviders();
  }, [uid, refreshProviders]);

  const handleSttChange = async (instanceId: string) => {
    setSttProviderId(instanceId);
    const current = getCapabilityDefaults(uid).stt;
    const inst = sttCapableInstances.find((p) => p.instanceId === instanceId);
    const modelId =
      instanceId === "device"
        ? "device_speech_recognition"
        : selectDefaultModelForCapability(inst?.discoveredModels || [], "stt")?.id ||
          (inst?.providerType === "groq"
            ? "whisper-large-v3-turbo"
            : "whisper-1");
    await setCapabilityDefaultBinding(uid, "stt", {
      ...current,
      providerInstanceId: instanceId,
      modelId,
    });
  };

  const updateVoicePrefs = (patch: Partial<VoiceApiSettings>) => {
    const next = saveVoiceApiSettings(uid, patch);
    setVoiceSettings(next);
    onVoiceSettingsChanged(next);
  };

  const activeVoiceProviderView =
    providers.find((p) => p.providerId === voiceSettings.providerId) ||
    providers[0];

  const handleSelectVoiceProvider = (provider: PublicVoiceProviderView) => {
    const firstVoice = provider.availableVoices[0]?.id || "liam";
    updateVoicePrefs({
      providerId: provider.providerId,
      voiceOptionId:
        provider.providerId === "device" ? settings.voiceId || firstVoice : firstVoice,
    });
  };

  const handleTest = async (providerId: VoiceProviderId) => {
    setBusyId(providerId);
    setFeedback(null);
    try {
      const res = await testVoiceProviderConnection(uid, providerId);
      setFeedback({ ok: res.ok, text: res.message });
      await refreshProviders();
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !editingProvider ||
      editingProvider.providerId === "device" ||
      editingProvider.providerId === "gemini" ||
      modalSaving
    ) {
      return;
    }
    setModalSaving(true);
    setModalError(null);
    try {
      const res = await configureVoiceProviderKey({
        uid,
        providerId: editingProvider.providerId,
        apiKey: draftKey,
      });
      setFeedback({ ok: true, text: res.message });
      setEditingProvider(null);
      setDraftKey("");
      await refreshProviders();
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : "Unable to save Voice API key."
      );
    } finally {
      setModalSaving(false);
    }
  };

  const handleRemoveKey = async () => {
    if (
      !editingProvider ||
      editingProvider.providerId === "device" ||
      editingProvider.providerId === "gemini" ||
      modalSaving
    ) {
      return;
    }
    setModalSaving(true);
    try {
      await removeVoiceProviderKey(uid, editingProvider.providerId);
      if (voiceSettings.providerId === editingProvider.providerId) {
        updateVoicePrefs({ providerId: "device", voiceOptionId: settings.voiceId });
      }
      setEditingProvider(null);
      setFeedback({
        ok: true,
        text: `Removed key for ${editingProvider.name}.`,
      });
      await refreshProviders();
    } finally {
      setModalSaving(false);
    }
  };

  const activeDeviceProfile =
    VOICE_PROFILES.find((v) => v.id === settings.voiceId) || VOICE_PROFILES[2];

  return (
    <div className="space-y-4">
      {/* Playback Controls */}
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-white">Auto-Read Chat Replies</p>
            <p className="text-xs text-slate-400">
              Speak responses automatically in chat mode
            </p>
          </div>
          <ToggleBtn
            checked={settings.autoSpeakInChat}
            label="Toggle auto read replies"
            onClick={() =>
              onUpdateSettings({ autoSpeakInChat: !settings.autoSpeakInChat })
            }
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-white">Fallback to Device Speech</p>
            <p className="text-xs text-slate-400">
              Use local Android/Device TTS if cloud Voice API fails
            </p>
          </div>
          <ToggleBtn
            checked={voiceSettings.fallbackToDevice}
            label="Toggle device TTS fallback"
            onClick={() =>
              updateVoicePrefs({ fallbackToDevice: !voiceSettings.fallbackToDevice })
            }
          />
        </div>

        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="font-medium text-slate-300">Speech Speed</span>
            <span className="font-mono text-sky-300">
              {voiceSettings.speechRate.toFixed(2)}x
            </span>
          </div>
          <input
            type="range"
            min={0.75}
            max={1.4}
            step={0.05}
            value={voiceSettings.speechRate}
            onChange={(e) =>
              updateVoicePrefs({ speechRate: Number(e.target.value) })
            }
            className="w-full accent-sky-400"
          />
        </div>

        <div>
          <label
            htmlFor="voice-stt-engine-select"
            className="block text-xs font-medium text-slate-300 mb-1.5"
          >
            Voice Input (Speech-to-Text Engine)
          </label>
          <select
            id="voice-stt-engine-select"
            value={sttProviderId}
            onChange={(e) => void handleSttChange(e.target.value)}
            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
          >
            <option value="device">Android / Device Speech Recognition</option>
            {sttCapableInstances.map((inst) => (
              <option key={inst.instanceId} value={inst.instanceId}>
                {inst.displayName} (Cloud Whisper STT)
              </option>
            ))}
          </select>
        </div>
      </div>

      {voiceError && (
        <div className="rounded-2xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          {voiceError}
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
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Voice Providers */}
      <div className="space-y-2.5">
        <div className="px-1">
          <h2 className="font-display text-base font-semibold text-white">
            Voice Speech Providers (Separate from Chat APIs)
          </h2>
          <p className="text-xs text-slate-400">
            Configure speech output independently with explicit capability visibility.
          </p>
        </div>

        {loading && providers.length === 0 ? (
          <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-[#081326] p-4 text-xs text-slate-300">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            <span>Loading Voice APIs...</span>
          </div>
        ) : (
          providers.map((provider) => {
            const isSelected = voiceSettings.providerId === provider.providerId;
            const isBusy = busyId === provider.providerId;

            return (
              <div
                key={provider.providerId}
                className={`rounded-2xl border p-4 space-y-3 ${
                  isSelected
                    ? "border-sky-400/50 bg-[#0B1B36]"
                    : "border-white/10 bg-[#081326]"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-display text-sm font-semibold text-white">
                      {provider.name}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {provider.lastStatusMessage}
                    </p>
                    <p className="mt-1.5 text-[11px] text-slate-300">
                      Capabilities:{" "}
                      <span className="text-slate-400">
                        {provider.capabilities.speechRecognition
                          ? "Recognition ✓"
                          : "Recognition ✕"}{" "}
                        · {provider.capabilities.textToSpeech ? "TTS ✓" : "TTS ✕"} ·{" "}
                        {provider.capabilities.realtimeConversation
                          ? "Realtime Audio ✓"
                          : "Standard Turns"}
                      </span>
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={
                      isSelected || (provider.requiresApiKey && !provider.hasApiKey)
                    }
                    onClick={() => handleSelectVoiceProvider(provider)}
                    className={`min-h-[38px] shrink-0 rounded-xl px-3 text-xs font-semibold ${
                      isSelected
                        ? "border border-sky-400/35 bg-sky-500/20 text-sky-200"
                        : "bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-40"
                    }`}
                  >
                    {isSelected ? "Active" : "Use"}
                  </button>
                </div>

                {provider.providerId === "gemini" && (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-xs font-mono text-slate-300">
                      Access: Server-Managed
                    </span>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleTest(provider.providerId)}
                      className="flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 text-xs font-medium text-sky-200 disabled:opacity-45"
                    >
                      {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>Test Connection</span>
                    </button>
                  </div>
                )}

                {provider.requiresApiKey && (
                  <>
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#040B18] px-3 py-2 text-xs">
                      <span className="text-slate-400">Voice Key</span>
                      <span className="font-mono text-slate-200">
                        {provider.hasApiKey ? provider.maskedKey : "Not configured"}
                      </span>
                    </div>

                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingProvider(provider);
                          setDraftKey("");
                          setModalError(null);
                        }}
                        className="min-h-[40px] flex-1 rounded-xl border border-white/12 bg-white/5 px-3 text-xs font-medium text-slate-100 hover:bg-white/10"
                      >
                        Configure
                      </button>
                      <button
                        type="button"
                        disabled={isBusy || !provider.hasApiKey}
                        onClick={() => void handleTest(provider.providerId)}
                        className="flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 text-xs font-medium text-sky-200 disabled:opacity-45"
                      >
                        {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>Verify Key</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Active Provider Voices + Test Playback */}
      {activeVoiceProviderView && (
        <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Voice Selection ({activeVoiceProviderView.name})
              </h3>
              <p className="text-xs text-slate-400">
                Choose a voice persona and test playback reliability on this device.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                unlockAudioPlayback();
                if (isSpeaking) {
                  onStopSpeaking();
                } else {
                  onPreviewVoice(activeDeviceProfile, voiceSettings);
                }
              }}
              className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
            >
              {isSpeaking ? (
                <>
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>Stop</span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>Test Voice</span>
                </>
              )}
            </button>
          </div>

          <div className="space-y-2">
            {activeVoiceProviderView.availableVoices.map((voice) => {
              const selected =
                voiceSettings.providerId === "device"
                  ? settings.voiceId === voice.id
                  : voiceSettings.voiceOptionId === voice.id;

              return (
                <button
                  key={voice.id}
                  type="button"
                  onClick={() => {
                    if (voiceSettings.providerId === "device") {
                      onUpdateSettings({ voiceId: voice.id });
                    }
                    updateVoicePrefs({ voiceOptionId: voice.id });
                  }}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl border px-3.5 py-2 text-left text-xs transition-colors ${
                    selected
                      ? "border-sky-400 bg-sky-500/15 text-white"
                      : "border-white/10 bg-[#040B18] text-slate-300"
                  }`}
                >
                  <span className="font-medium">{voice.label}</span>
                  {selected && (
                    <span className="text-[11px] font-semibold text-sky-300">
                      Selected
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Voice Key Modal */}
      {editingProvider && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm p-4 pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <form
            onSubmit={handleSaveKey}
            className="w-full max-w-[400px] rounded-3xl border border-white/15 bg-[#0A152B] p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white">
                Configure {editingProvider.name}
              </h2>
              <button
                type="button"
                onClick={() => setEditingProvider(null)}
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-400"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {modalError}
              </div>
            )}

            <div>
              <label
                htmlFor="voice-api-key-input"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                API Key (stored locally on device only)
              </label>
              <input
                id="voice-api-key-input"
                type="password"
                value={draftKey}
                onChange={(e) => setDraftKey(e.target.value)}
                placeholder={
                  editingProvider.providerId === "elevenlabs"
                    ? "sk_..."
                    : editingProvider.providerId === "openai"
                      ? "sk-..."
                      : "AIza..."
                }
                className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 font-mono text-xs text-white focus:border-sky-400 focus:outline-none"
              />
            </div>

            <div className="flex flex-col gap-2">
              <button
                type="submit"
                disabled={modalSaving || !draftKey.trim()}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-sky-500 text-sm font-semibold text-slate-950 disabled:opacity-50"
              >
                {modalSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{modalSaving ? "Verifying..." : "Save Voice Key"}</span>
              </button>
              {editingProvider.hasApiKey && (
                <button
                  type="button"
                  disabled={modalSaving}
                  onClick={() => void handleRemoveKey()}
                  className="min-h-[44px] w-full rounded-xl border border-rose-400/30 bg-rose-500/10 text-xs font-medium text-rose-200"
                >
                  Remove Voice Key
                </button>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function ToggleBtn({
  checked,
  label,
  onClick,
}: {
  checked: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onClick}
      className={`relative inline-flex h-8 w-14 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
        checked ? "border-sky-400/40 bg-sky-500" : "border-white/15 bg-[#040B18]"
      }`}
    >
      <span
        className={`inline-block h-6 w-6 transform rounded-full bg-white transition-transform ${
          checked ? "translate-x-7" : "translate-x-1"
        }`}
      />
    </button>
  );
}

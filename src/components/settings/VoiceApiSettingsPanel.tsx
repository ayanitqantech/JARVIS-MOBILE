import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Play,
  RefreshCw,
  Square,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { VOICE_PROFILES } from "../../constants/jarvisDefaults";
import {
  getCapabilityDefaults,
  getVoiceApiSettings,
  saveVoiceApiSettings,
} from "../../services/localAccountStore";
import {
  filterModelsByCapability,
  getMergedModelsForInstance,
  selectDefaultModelForCapability,
} from "../../services/providers/universalModelRegistry";
import {
  ensureUniversalProvidersInitialized,
  setCapabilityDefaultBinding,
  testUniversalProviderInstance,
} from "../../services/providers/universalProviderService";
import { listVoiceProviders, testVoiceProviderConnection } from "../../services/voice/voiceProviders";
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
  onOpenAiProviders?: () => void;
  onUniversalStateChanged?: () => void;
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
  onOpenAiProviders,
  onUniversalStateChanged,
}: VoiceApiSettingsPanelProps) {
  const [voiceSettings, setVoiceSettings] = useState<VoiceApiSettings>(() =>
    getVoiceApiSettings(uid)
  );
  const [legacyVoiceViews, setLegacyVoiceViews] = useState<
    PublicVoiceProviderView[]
  >([]);
  const [universalInstances, setUniversalInstances] = useState<
    UniversalProviderInstance[]
  >([]);
  const [sttProviderId, setSttProviderId] = useState<string>(
    () => getCapabilityDefaults(uid).stt.providerInstanceId
  );
  const [ttsProviderId, setTtsProviderId] = useState<string>(
    () =>
      getCapabilityDefaults(uid).tts.providerInstanceId ||
      getVoiceApiSettings(uid).providerId ||
      "device"
  );
  const [ttsModelId, setTtsModelId] = useState<string>(
    () => getCapabilityDefaults(uid).tts.modelId || ""
  );
  const [loading, setLoading] = useState(true);
  const [testingTts, setTestingTts] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  const refreshData = useCallback(async () => {
    setLoading(true);
    try {
      const [voiceViews, universal] = await Promise.all([
        listVoiceProviders(uid),
        ensureUniversalProvidersInitialized(uid),
      ]);
      const deduped = Array.from(
        new Map(universal.map((p) => [p.instanceId, p])).values()
      );
      setLegacyVoiceViews(voiceViews);
      setUniversalInstances(deduped);

      const capDefaults = getCapabilityDefaults(uid);
      const currentVoice = getVoiceApiSettings(uid);
      setVoiceSettings(currentVoice);
      setSttProviderId(capDefaults.stt.providerInstanceId || "device");
      setTtsProviderId(
        capDefaults.tts.providerInstanceId || currentVoice.providerId || "device"
      );
      setTtsModelId(capDefaults.tts.modelId || currentVoice.voiceOptionId || "");
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  const sttCapableInstances = useMemo(
    () =>
      universalInstances.filter(
        (p) => p.enabled && p.providerType !== "elevenlabs" && p.capabilities.stt
      ),
    [universalInstances]
  );

  const ttsCapableInstances = useMemo(
    () =>
      universalInstances.filter(
        (p) => p.enabled && p.capabilities.tts
      ),
    [universalInstances]
  );

  const updateVoicePrefs = (patch: Partial<VoiceApiSettings>) => {
    const next = saveVoiceApiSettings(uid, patch);
    setVoiceSettings(next);
    onVoiceSettingsChanged(next);
    return next;
  };

  const handleSttChange = async (instanceId: string) => {
    setSttProviderId(instanceId);
    const current = getCapabilityDefaults(uid).stt;
    const inst = sttCapableInstances.find((p) => p.instanceId === instanceId);
    const modelId =
      instanceId === "device"
        ? "device_speech_recognition"
        : selectDefaultModelForCapability(
            inst ? getMergedModelsForInstance(uid, inst) : [],
            "stt"
          )?.id ||
          (inst?.providerType === "groq"
            ? "whisper-large-v3-turbo"
            : "whisper-1");
    await setCapabilityDefaultBinding(uid, "stt", {
      ...current,
      providerInstanceId: instanceId,
      modelId,
    });
    onUniversalStateChanged?.();
  };

  const handleTtsEngineChange = async (instanceId: string) => {
    setTtsProviderId(instanceId);
    setFeedback(null);
    const currentTtsBinding = getCapabilityDefaults(uid).tts;

    if (instanceId === "device") {
      const deviceVoice = settings.voiceId || VOICE_PROFILES[2].id;
      setTtsModelId(deviceVoice);
      updateVoicePrefs({
        providerId: "device",
        voiceOptionId: deviceVoice,
      });
      await setCapabilityDefaultBinding(uid, "tts", {
        ...currentTtsBinding,
        providerInstanceId: "device",
        modelId: deviceVoice,
        allowFallback: voiceSettings.fallbackToDevice,
      });
      onUniversalStateChanged?.();
      return;
    }

    const inst = ttsCapableInstances.find((p) => p.instanceId === instanceId);
    const models = inst
      ? filterModelsByCapability(getMergedModelsForInstance(uid, inst), "tts")
      : [];
    const legacyView = legacyVoiceViews.find(
      (v) => v.providerId === instanceId
    );
    const defaultModelOrVoice =
      models[0]?.id ||
      legacyView?.availableVoices[0]?.id ||
      (inst?.providerType === "elevenlabs"
        ? "EXAVITQu4vr4xnSDxMaL"
        : inst?.providerType === "gemini"
          ? "Kore"
          : "alloy");

    setTtsModelId(defaultModelOrVoice);
    const mappedLegacyProvider: VoiceProviderId =
      instanceId === "gemini" ||
      instanceId === "elevenlabs" ||
      instanceId === "openai"
        ? instanceId
        : "device";

    if (mappedLegacyProvider !== "device") {
      updateVoicePrefs({
        providerId: mappedLegacyProvider,
        voiceOptionId:
          instanceId === "openai"
            ? legacyView?.availableVoices[0]?.id || "alloy"
            : defaultModelOrVoice,
      });
    }

    await setCapabilityDefaultBinding(uid, "tts", {
      ...currentTtsBinding,
      providerInstanceId: instanceId,
      modelId: defaultModelOrVoice,
      protocol: inst?.protocol,
      allowFallback: voiceSettings.fallbackToDevice,
    });
    onUniversalStateChanged?.();
  };

  const handleToggleFallbackToDevice = async () => {
    const nextFallback = !voiceSettings.fallbackToDevice;
    updateVoicePrefs({ fallbackToDevice: nextFallback });
    const currentTts = getCapabilityDefaults(uid).tts;
    await setCapabilityDefaultBinding(uid, "tts", {
      ...currentTts,
      allowFallback: nextFallback,
    });
    onUniversalStateChanged?.();
  };

  const selectedSttInstance = sttCapableInstances.find(
    (p) => p.instanceId === sttProviderId
  );
  const selectedSttNeedsKey = Boolean(
    selectedSttInstance &&
      selectedSttInstance.requiresApiKey &&
      !selectedSttInstance.serverManaged &&
      !selectedSttInstance.keySlots.some((s) => s.enabled && s.hasKey)
  );

  const selectedTtsInstance = ttsCapableInstances.find(
    (p) => p.instanceId === ttsProviderId
  );
  const selectedTtsNeedsKey = Boolean(
    selectedTtsInstance &&
      selectedTtsInstance.requiresApiKey &&
      !selectedTtsInstance.serverManaged &&
      !selectedTtsInstance.keySlots.some((s) => s.enabled && s.hasKey)
  );

  const selectedTtsLegacyView = legacyVoiceViews.find(
    (v) => v.providerId === ttsProviderId
  );

  const ttsVoiceOptions = useMemo(() => {
    if (ttsProviderId === "device") {
      return VOICE_PROFILES.map((v) => ({
        id: v.id,
        label: `${v.name} (${v.tone})`,
      }));
    }
    if (selectedTtsInstance?.providerType === "elevenlabs") {
      const merged = filterModelsByCapability(
        getMergedModelsForInstance(uid, selectedTtsInstance),
        "tts"
      );
      if (merged.length > 0) {
        return merged.map((m) => ({
          id: m.id,
          label: m.displayName,
        }));
      }
    }
    if (selectedTtsLegacyView) {
      return selectedTtsLegacyView.availableVoices;
    }
    if (selectedTtsInstance) {
      return filterModelsByCapability(
        getMergedModelsForInstance(uid, selectedTtsInstance),
        "tts"
      ).map((m) => ({
        id: m.id,
        label: m.displayName,
      }));
    }
    return [];
  }, [ttsProviderId, selectedTtsInstance, selectedTtsLegacyView, uid]);

  const handleSelectVoiceOption = async (voiceId: string) => {
    setTtsModelId(voiceId);
    if (ttsProviderId === "device") {
      onUpdateSettings({ voiceId });
      updateVoicePrefs({ providerId: "device", voiceOptionId: voiceId });
    } else if (
      ttsProviderId === "gemini" ||
      ttsProviderId === "elevenlabs" ||
      ttsProviderId === "openai"
    ) {
      updateVoicePrefs({
        providerId: ttsProviderId,
        voiceOptionId: voiceId,
      });
    }

    const currentTts = getCapabilityDefaults(uid).tts;
    await setCapabilityDefaultBinding(uid, "tts", {
      ...currentTts,
      providerInstanceId: ttsProviderId,
      modelId:
        ttsProviderId === "openai"
          ? currentTts.modelId || "gpt-4o-mini-tts"
          : voiceId,
    });
    onUniversalStateChanged?.();
  };

  const handleVerifyTtsEngine = async () => {
    setTestingTts(true);
    setFeedback(null);
    try {
      if (ttsProviderId === "device" || ttsProviderId === "gemini") {
        const res = await testVoiceProviderConnection(
          uid,
          ttsProviderId as VoiceProviderId
        );
        setFeedback({ ok: res.ok, text: res.message });
      } else {
        const res = await testUniversalProviderInstance(uid, ttsProviderId);
        setFeedback({
          ok: res.ok,
          text: res.ok ? `${res.message} (${res.latencyMs} ms)` : res.message,
        });
      }
      await refreshData();
    } finally {
      setTestingTts(false);
    }
  };

  const activeDeviceProfile =
    VOICE_PROFILES.find((v) => v.id === settings.voiceId) || VOICE_PROFILES[2];

  return (
    <div className="space-y-4">
      {/* Playback & Input Routing */}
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
              Use local Android/Device TTS if cloud speech fails
            </p>
          </div>
          <ToggleBtn
            checked={voiceSettings.fallbackToDevice}
            label="Toggle device TTS fallback"
            onClick={() => void handleToggleFallbackToDevice()}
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

        <div className="space-y-2">
          <label
            htmlFor="voice-stt-engine-select"
            className="block text-xs font-medium text-slate-300"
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

          {selectedSttNeedsKey && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
              <span className="flex items-center gap-1.5 min-w-0">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {selectedSttInstance?.displayName} key is missing.
                </span>
              </span>
              {onOpenAiProviders && (
                <button
                  type="button"
                  onClick={onOpenAiProviders}
                  className="shrink-0 rounded-lg border border-sky-400/35 bg-sky-500/20 px-2.5 py-1 font-semibold text-sky-200"
                >
                  Manage Key
                </button>
              )}
            </div>
          )}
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

      {/* Unified Voice Output Engine & Persona Selection */}
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-white">
              Voice Output (Text-to-Speech)
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Select your speech engine and voice profile. API keys are managed centrally in AI Providers &amp; Models.
            </p>
          </div>
          {loading && <Loader2 className="h-4 w-4 animate-spin text-sky-400 shrink-0" />}
        </div>

        <div>
          <label
            htmlFor="voice-tts-engine-select"
            className="block text-xs font-medium text-slate-300 mb-1.5"
          >
            Speech Output Engine
          </label>
          <select
            id="voice-tts-engine-select"
            value={ttsProviderId}
            onChange={(e) => void handleTtsEngineChange(e.target.value)}
            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
          >
            <option value="device">Android / Device Speech (Built-in)</option>
            {ttsCapableInstances.map((inst) => {
              const hasKey =
                inst.serverManaged ||
                !inst.requiresApiKey ||
                inst.keySlots.some((s) => s.enabled && s.hasKey);
              return (
                <option key={inst.instanceId} value={inst.instanceId}>
                  {inst.displayName}
                  {hasKey ? "" : " (Needs Key)"}
                </option>
              );
            })}
          </select>
        </div>

        {selectedTtsNeedsKey && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
            <span className="min-w-0">
              {selectedTtsInstance?.displayName} requires an API key in AI Providers &amp; Models.
            </span>
            {onOpenAiProviders && (
              <button
                type="button"
                onClick={onOpenAiProviders}
                className="shrink-0 rounded-lg border border-sky-400/35 bg-sky-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/30"
              >
                Manage Key in AI Providers &amp; Models
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            disabled={testingTts || selectedTtsNeedsKey}
            onClick={() => void handleVerifyTtsEngine()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-45"
          >
            {testingTts ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>Test Engine</span>
          </button>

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

        {ttsVoiceOptions.length > 0 && (
          <div className="space-y-2 pt-1">
            <p className="text-xs font-medium text-slate-300">
              Voice Profile ({selectedTtsInstance?.displayName || "Device Speech"})
            </p>
            {ttsVoiceOptions.map((voice) => {
              const selected =
                ttsProviderId === "device"
                  ? settings.voiceId === voice.id
                  : ttsProviderId === "openai"
                    ? voiceSettings.voiceOptionId === voice.id
                    : (ttsModelId || voiceSettings.voiceOptionId) === voice.id;

              return (
                <button
                  key={voice.id}
                  type="button"
                  onClick={() => void handleSelectVoiceOption(voice.id)}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl border px-3.5 py-2 text-left text-xs transition-colors ${
                    selected
                      ? "border-sky-400 bg-sky-500/15 text-white"
                      : "border-white/10 bg-[#040B18] text-slate-300"
                  }`}
                >
                  <span className="font-medium truncate pr-2">{voice.label}</span>
                  {selected && (
                    <span className="text-[11px] font-semibold text-sky-300 shrink-0">
                      Selected
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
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

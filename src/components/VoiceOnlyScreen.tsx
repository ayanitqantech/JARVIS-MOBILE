import { Mic, MicOff, PhoneOff, VolumeX } from "lucide-react";
import { APP_NAME, APP_SUBTITLE } from "../constants/jarvisDefaults";
import { unlockAudioPlayback } from "../services/voiceService";
import { JarvisOrb } from "./JarvisOrb";

interface VoiceOnlyScreenProps {
  mode: "idle" | "listening" | "thinking" | "speaking";
  useRingEmblem: boolean;
  liveCaption: string;
  voiceError: string | null;
  onToggleMic: () => void;
  onStopSpeaking: () => void;
  onEndSession: () => void;
}

export function VoiceOnlyScreen({
  mode,
  useRingEmblem,
  liveCaption,
  voiceError,
  onToggleMic,
  onStopSpeaking,
  onEndSession,
}: VoiceOnlyScreenProps) {
  const statusText =
    mode === "listening"
      ? "Listening..."
      : mode === "thinking"
        ? "Thinking..."
        : mode === "speaking"
          ? "Speaking..."
          : "Tap the orb or mic to speak";

  const handleOrbOrMicTap = () => {
    unlockAudioPlayback();
    onToggleMic();
  };

  return (
    <div className="flex h-full flex-col justify-between bg-[radial-gradient(circle_at_center,rgba(14,165,233,0.16)_0%,rgba(3,9,20,1)_68%)] px-6 pt-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-top)))] pb-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-bottom)))]">
      {/* Minimal Header */}
      <div className="text-center">
        <p className="font-display text-lg font-semibold text-white">
          {APP_NAME}
        </p>
        <p className="text-xs text-slate-400">
          {APP_SUBTITLE} · Voice Mode
        </p>
      </div>

      {/* Central Animated Orb */}
      <div className="flex flex-col items-center justify-center text-center">
        <JarvisOrb
          mode={mode}
          size="lg"
          useRingEmblem={useRingEmblem}
          onClick={handleOrbOrMicTap}
        />

        <p className="mt-8 font-display text-xl font-medium text-white">
          {statusText}
        </p>

        {liveCaption && (
          <p className="mt-3 max-w-xs text-sm text-slate-300 line-clamp-3">
            {liveCaption}
          </p>
        )}

        {voiceError && (
          <p className="mt-3 max-w-xs rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {voiceError}
          </p>
        )}
      </div>

      {/* Voice Session Controls */}
      <div className="flex items-center justify-center gap-4">
        <button
          type="button"
          onClick={handleOrbOrMicTap}
          aria-label={mode === "listening" ? "Stop listening" : "Start listening"}
          className={`flex h-14 w-14 items-center justify-center rounded-full border transition-colors ${
            mode === "listening"
              ? "border-sky-300 bg-sky-500 text-slate-950"
              : "border-white/15 bg-white/8 text-white hover:bg-white/15"
          }`}
        >
          {mode === "listening" ? (
            <MicOff className="h-6 w-6" />
          ) : (
            <Mic className="h-6 w-6" />
          )}
        </button>

        {mode === "speaking" && (
          <button
            type="button"
            onClick={onStopSpeaking}
            aria-label="Stop speaking"
            className="flex h-14 items-center gap-2 rounded-full border border-sky-400/35 bg-sky-500/15 px-5 text-sm font-medium text-sky-200 hover:bg-sky-500/25 transition-colors"
          >
            <VolumeX className="h-5 w-5" />
            <span>Mute</span>
          </button>
        )}

        <button
          type="button"
          onClick={onEndSession}
          aria-label="End voice session"
          className="flex h-14 items-center gap-2.5 rounded-full bg-rose-500 px-6 text-sm font-semibold text-white hover:bg-rose-400 transition-colors"
        >
          <PhoneOff className="h-5 w-5" />
          <span>End Session</span>
        </button>
      </div>
    </div>
  );
}

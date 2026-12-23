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
    <div className="flex h-full flex-col justify-between bg-[#F9FAFB] dark:bg-[#0F1115] px-6 pt-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-top)))] pb-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-bottom)))] transition-colors">
      {/* Minimal Header */}
      <div className="text-center">
        <p className="font-display text-lg font-semibold text-zinc-900 dark:text-white">
          {APP_NAME}
        </p>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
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

        <p className="mt-8 font-display text-xl font-medium text-zinc-900 dark:text-white">
          {statusText}
        </p>

        {liveCaption && (
          <p className="mt-3 max-w-xs text-sm text-zinc-600 dark:text-zinc-300 line-clamp-3">
            {liveCaption}
          </p>
        )}

        {voiceError && (
          <p className="mt-3 max-w-xs rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-400/30 dark:bg-amber-500/10 dark:text-amber-200">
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
              ? "border-[var(--jarvis-accent)] bg-[var(--jarvis-accent)] text-white"
              : "border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-100 dark:border-white/15 dark:bg-white/8 dark:text-white dark:hover:bg-white/15"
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
            className="flex h-14 items-center gap-2 rounded-full border border-[var(--jarvis-accent)]/30 bg-[var(--jarvis-accent-soft)] px-5 text-sm font-medium text-[var(--jarvis-accent-text)] hover:opacity-90 transition-opacity"
          >
            <VolumeX className="h-5 w-5" />
            <span>Mute</span>
          </button>
        )}

        <button
          type="button"
          onClick={onEndSession}
          aria-label="End voice session"
          className="flex h-14 items-center gap-2.5 rounded-full bg-rose-600 px-6 text-sm font-semibold text-white hover:bg-rose-500 transition-colors"
        >
          <PhoneOff className="h-5 w-5" />
          <span>End Session</span>
        </button>
      </div>
    </div>
  );
}

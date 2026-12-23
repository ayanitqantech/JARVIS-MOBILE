import { useState } from "react";
import { JARVIS_RING_EMBLEM } from "../constants/jarvisDefaults";

interface JarvisOrbProps {
  mode: "idle" | "listening" | "thinking" | "speaking";
  size?: "sm" | "lg";
  useRingEmblem?: boolean;
  onClick?: () => void;
}

export function JarvisOrb({
  mode,
  size = "sm",
  useRingEmblem = false,
  onClick,
}: JarvisOrbProps) {
  const [imgError, setImgError] = useState(false);

  const dimensions =
    size === "lg" ? "h-44 w-44 sm:h-48 sm:w-48" : "h-24 w-24 sm:h-28 sm:w-28";

  const scaleClass =
    mode === "listening"
      ? "scale-105"
      : mode === "speaking"
        ? "scale-[1.03]"
        : mode === "thinking"
          ? "scale-95"
          : "scale-100";

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="JARVIS core visual"
      className={`relative flex ${dimensions} items-center justify-center rounded-full transition-transform duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--jarvis-accent)] ${scaleClass}`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -inset-4 rounded-full blur-2xl transition-opacity duration-300 bg-[var(--jarvis-accent)] ${
          mode === "listening"
            ? "opacity-28"
            : mode === "speaking"
              ? "opacity-24"
              : mode === "thinking"
                ? "opacity-20"
                : "opacity-10"
        }`}
      />

      {useRingEmblem && !imgError ? (
        <div className="relative h-full w-full overflow-hidden rounded-full border border-zinc-200 bg-zinc-900 shadow-lg dark:border-white/15 dark:bg-[#111318]">
          <img
            src={JARVIS_RING_EMBLEM}
            alt="JARVIS emblem"
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="h-full w-full object-cover object-[50%_38%] scale-125"
          />
        </div>
      ) : (
        <div className="relative h-full w-full rounded-full border border-zinc-300/60 bg-[#171a22] shadow-xl overflow-hidden dark:border-white/15 dark:bg-[#111318]">
          <div
            aria-hidden="true"
            className="orb-spin absolute -inset-2 rounded-full bg-[conic-gradient(from_45deg,var(--jarvis-accent),rgba(24,24,27,0.12)_35%,rgba(161,161,170,0.45)_62%,rgba(24,24,27,0.12)_85%,var(--jarvis-accent))] blur-[8px] opacity-65"
          />
          <div
            aria-hidden="true"
            className="orb-breathe absolute inset-2 rounded-full bg-[radial-gradient(circle_at_35%_30%,rgba(244,244,245,0.42),rgba(113,113,122,0.22)_46%,rgba(15,17,21,0.95)_80%)]"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 rounded-full ring-1 ring-inset ring-white/15"
          />
        </div>
      )}
    </button>
  );
}

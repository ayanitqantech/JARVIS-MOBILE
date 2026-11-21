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
      className={`relative flex ${dimensions} items-center justify-center rounded-full transition-transform duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${scaleClass}`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -inset-4 rounded-full blur-2xl transition-opacity duration-300 ${
          mode === "listening"
            ? "bg-sky-400/40 opacity-100"
            : mode === "speaking"
              ? "bg-blue-500/35 opacity-95"
              : mode === "thinking"
                ? "bg-cyan-400/30 opacity-90"
                : "bg-sky-500/20 opacity-75"
        }`}
      />

      {useRingEmblem && !imgError ? (
        <div className="relative h-full w-full overflow-hidden rounded-full border border-sky-400/35 bg-[#030914] shadow-[0_0_36px_rgba(14,165,233,0.28)]">
          <img
            src={JARVIS_RING_EMBLEM}
            alt="JARVIS emblem"
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="h-full w-full object-cover object-[50%_38%] scale-125"
          />
        </div>
      ) : (
        <div className="relative h-full w-full rounded-full border border-sky-300/30 bg-[#051226] shadow-[0_0_40px_rgba(37,99,235,0.35),inset_0_0_24px_rgba(56,189,248,0.35)] overflow-hidden">
          <div
            aria-hidden="true"
            className="orb-spin absolute -inset-2 rounded-full bg-[conic-gradient(from_45deg,rgba(56,189,248,0.85),rgba(15,23,42,0.1)_30%,rgba(37,99,235,0.9)_58%,rgba(15,23,42,0.1)_85%,rgba(125,211,252,0.85))] blur-[6px] opacity-85"
          />
          <div
            aria-hidden="true"
            className="orb-breathe absolute inset-2 rounded-full bg-[radial-gradient(circle_at_35%_30%,rgba(186,230,253,0.65),rgba(14,165,233,0.28)_45%,rgba(3,9,20,0.94)_78%)]"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 rounded-full ring-1 ring-inset ring-sky-200/35"
          />
        </div>
      )}
    </button>
  );
}

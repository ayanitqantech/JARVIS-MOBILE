import { ArrowLeft, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import {
  APP_NAME,
  APP_SUBTITLE,
  COMPANY_ATTRIBUTION,
} from "../constants/jarvisDefaults";
import {
  getInstalledAppInfo,
  type InstalledAppInfo,
} from "../services/appUpdateService";
import { JarvisOrb } from "./JarvisOrb";

interface AboutScreenProps {
  useRingEmblem: boolean;
  onBack: () => void;
  onOpenUpdates?: () => void;
}

export function AboutScreen({
  useRingEmblem,
  onBack,
  onOpenUpdates,
}: AboutScreenProps) {
  const [installed, setInstalled] = useState<InstalledAppInfo | null>(null);

  useEffect(() => {
    void getInstalledAppInfo().then(setInstalled);
  }, []);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#030914]">
      <header className="flex shrink-0 items-center justify-between border-b border-white/8 bg-[#030914] px-2 pt-[var(--jarvis-safe-top)] min-h-[calc(3.5rem+var(--jarvis-safe-top))]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Go back"
          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-200 hover:bg-white/5"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>

        <h1 className="font-display text-base font-semibold text-white truncate px-2">
          About {APP_NAME}
        </h1>

        <div className="w-11 shrink-0" aria-hidden="true" />
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-6 pb-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-bottom)))] flex flex-col items-center justify-between gap-6 text-center">
        <div className="flex flex-col items-center mt-4">
          <JarvisOrb mode="idle" size="sm" useRingEmblem={useRingEmblem} />

          <h2 className="mt-6 font-display text-3xl font-semibold tracking-tight text-white">
            {APP_NAME}
          </h2>
          <p className="mt-1 text-sm font-medium text-sky-300">
            {APP_SUBTITLE}
          </p>

          <p className="mt-5 max-w-xs text-sm leading-relaxed text-slate-300">
            A focused, conversational AI assistant built for mobile voice and text interaction with private account-isolated history.
          </p>

          {onOpenUpdates && (
            <button
              type="button"
              onClick={onOpenUpdates}
              className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-sky-400/30 bg-sky-500/15 px-4 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Check for App Updates</span>
            </button>
          )}
        </div>

        <div className="w-full rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-1.5 text-xs text-slate-400">
          <p className="font-medium text-white">{COMPANY_ATTRIBUTION}</p>
          <p>
            {APP_NAME} ·{" "}
            {installed
              ? `v${installed.versionName} (Build ${installed.versionCode})`
              : APP_SUBTITLE}
          </p>
        </div>
      </div>
    </div>
  );
}

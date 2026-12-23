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
import { getActiveCompanyIdentity } from "../services/platform/platformConfigService";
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
  const identity = getActiveCompanyIdentity();

  useEffect(() => {
    void getInstalledAppInfo().then(setInstalled);
  }, []);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#F6F8FC] text-zinc-900 dark:bg-[#0F1115] dark:text-zinc-100">
      <header className="flex shrink-0 items-center justify-between border-b border-zinc-200/80 bg-white px-2 sm:px-3 pt-[var(--jarvis-safe-top)] min-h-[calc(3.5rem+var(--jarvis-safe-top))] dark:border-white/8 dark:bg-[#0F1115]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Go back"
          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/8 transition-colors"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>

        <h1 className="font-display text-base font-semibold text-zinc-950 dark:text-white truncate px-2">
          About {APP_NAME}
        </h1>

        <div className="w-11 shrink-0" aria-hidden="true" />
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-6 pb-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-bottom)))]">
        <div className="mx-auto flex min-h-full w-full max-w-xl flex-col items-center justify-between gap-6 text-center">
          <div className="flex flex-col items-center mt-4">
            <JarvisOrb mode="idle" size="sm" useRingEmblem={useRingEmblem} />

            <h2 className="mt-6 font-display text-3xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              {APP_NAME}
            </h2>
            <p className="mt-1 text-sm font-medium text-[var(--jarvis-accent)] dark:text-[var(--jarvis-accent-text)]">
              {APP_SUBTITLE}
            </p>

            <p className="mt-5 max-w-sm text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
              A focused, conversational AI assistant built for voice and text interaction with private account-isolated history and intelligent multi-provider routing.
            </p>

            {onOpenUpdates && (
              <button
                type="button"
                onClick={onOpenUpdates}
                className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 text-xs font-semibold text-zinc-800 hover:bg-zinc-50 dark:border-white/12 dark:bg-[#171a22] dark:text-zinc-100 dark:hover:bg-[#1e222d] transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Check for App Updates</span>
              </button>
            )}
          </div>

          <div className="w-full rounded-2xl border border-zinc-200 bg-white p-4 space-y-1.5 text-xs text-zinc-500 dark:border-white/10 dark:bg-[#171a22] dark:text-zinc-400">
            <p className="font-medium text-zinc-900 dark:text-white">
              {identity.attribution || COMPANY_ATTRIBUTION}
            </p>
            <p>
              Created by <span className="font-medium text-zinc-700 dark:text-zinc-200">{identity.creator}</span>, Founder &amp; CEO of{" "}
              <span className="font-medium text-zinc-700 dark:text-zinc-200">{identity.company}</span>
            </p>
            <p>
              {identity.product} · {identity.project} ·{" "}
              {installed
                ? `v${installed.versionName} (Build ${installed.versionCode})`
                : APP_SUBTITLE}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

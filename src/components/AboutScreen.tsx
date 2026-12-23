import { ArrowLeft, Cloud, FileText, RefreshCw, ShieldCheck } from "lucide-react";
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
import {
  getActiveCompanyIdentity,
  getActiveRetentionPolicy,
} from "../services/platform/platformConfigService";
import { JarvisOrb } from "./JarvisOrb";

interface AboutScreenProps {
  useRingEmblem: boolean;
  onBack: () => void;
  onOpenUpdates?: () => void;
  onOpenPrivacy?: () => void;
  onOpenTerms?: () => void;
}

export function AboutScreen({
  useRingEmblem,
  onBack,
  onOpenUpdates,
  onOpenPrivacy,
  onOpenTerms,
}: AboutScreenProps) {
  const [installed, setInstalled] = useState<InstalledAppInfo | null>(null);
  const identity = getActiveCompanyIdentity();
  const retention = getActiveRetentionPolicy();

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
          <div className="flex w-full flex-col items-center mt-4">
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

            <div className="mt-6 w-full rounded-2xl border border-zinc-200 bg-white p-4 text-left space-y-2.5 text-xs dark:border-white/10 dark:bg-[#171a22]">
              <div className="flex items-center gap-2 text-zinc-950 dark:text-white">
                <Cloud className="h-4 w-4 text-[var(--jarvis-accent)]" />
                <p className="font-display text-sm font-semibold">
                  Personal Cloud Storage &amp; Sync
                </p>
              </div>
              <p className="leading-relaxed text-zinc-600 dark:text-zinc-300">
                Sign in with Google or email to link your personal cloud account to a permanent Firebase UID. Supported data syncs automatically across devices and restores after reinstalling the app. Offline changes queue locally and sync when you reconnect.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-[11px]">
                <div className="rounded-xl bg-zinc-50 p-2.5 dark:bg-[#0F1115]">
                  <p className="font-semibold text-zinc-900 dark:text-white">
                    {retention.chatHistoryDays} Days
                  </p>
                  <p className="text-zinc-500 dark:text-zinc-400">Chat history</p>
                </div>
                <div className="rounded-xl bg-zinc-50 p-2.5 dark:bg-[#0F1115]">
                  <p className="font-semibold text-zinc-900 dark:text-white">
                    Lifetime
                  </p>
                  <p className="text-zinc-500 dark:text-zinc-400">
                    Memory &amp; settings
                  </p>
                </div>
                <div className="rounded-xl bg-zinc-50 p-2.5 dark:bg-[#0F1115]">
                  <p className="font-semibold text-zinc-900 dark:text-white">
                    {retention.minRetentionDays}–{retention.maxRetentionDays} Days
                  </p>
                  <p className="text-zinc-500 dark:text-zinc-400">File metadata</p>
                </div>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Binary attachments stay local-only on your device to respect free-tier limits. Logging out or uninstalling never deletes your cloud data.
              </p>
            </div>

            <div className="mt-5 flex w-full flex-wrap items-center justify-center gap-2.5">
              {onOpenUpdates && (
                <button
                  type="button"
                  onClick={onOpenUpdates}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 text-xs font-semibold text-zinc-800 hover:bg-zinc-50 dark:border-white/12 dark:bg-[#171a22] dark:text-zinc-100 dark:hover:bg-[#1e222d] transition-colors"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Check for Updates</span>
                </button>
              )}
              {onOpenPrivacy && (
                <button
                  type="button"
                  onClick={onOpenPrivacy}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 text-xs font-semibold text-zinc-800 hover:bg-zinc-50 dark:border-white/12 dark:bg-[#171a22] dark:text-zinc-100 dark:hover:bg-[#1e222d] transition-colors"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>Privacy Policy</span>
                </button>
              )}
              {onOpenTerms && (
                <button
                  type="button"
                  onClick={onOpenTerms}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 text-xs font-semibold text-zinc-800 hover:bg-zinc-50 dark:border-white/12 dark:bg-[#171a22] dark:text-zinc-100 dark:hover:bg-[#1e222d] transition-colors"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>Terms</span>
                </button>
              )}
            </div>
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

import { AlertTriangle, Download, X } from "lucide-react";
import type { AppUpdateManifest } from "../types/jarvis";

interface UpdatePromptBannerProps {
  installedVersionName: string;
  installedVersionCode: number;
  manifest: AppUpdateManifest;
  signingCertMatched?: boolean;
  onUpdateNow: () => void;
  onDismiss: () => void;
}

export function UpdatePromptBanner({
  installedVersionName,
  installedVersionCode,
  manifest,
  signingCertMatched,
  onUpdateNow,
  onDismiss,
}: UpdatePromptBannerProps) {
  const notePreview = manifest.releaseNotes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(" · ")
    .slice(0, 140);

  return (
    <div
      role="dialog"
      aria-label="App update available"
      className="fixed inset-x-3 bottom-[calc(4.5rem+var(--jarvis-safe-bottom))] z-40 mx-auto max-w-md rounded-2xl border border-[var(--jarvis-accent)]/35 bg-white/95 p-3.5 shadow-2xl backdrop-blur-md dark:bg-[#17191f]/95"
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--jarvis-accent-soft)] text-[var(--jarvis-accent-text)]">
          <Download className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-semibold text-zinc-900 dark:text-white">
              JARVIS v{manifest.versionName} Available
            </p>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss update notification"
              className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/10 dark:hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            Current: v{installedVersionName} (build {installedVersionCode}) → New:
            {" "}v{manifest.versionName} (build {manifest.versionCode})
          </p>
          {notePreview ? (
            <p className="text-[11px] text-zinc-600 dark:text-zinc-300 line-clamp-2">
              {notePreview}
            </p>
          ) : null}
          {signingCertMatched === false && (
            <div className="flex items-start gap-1.5 rounded-lg border border-amber-300/60 bg-amber-50 px-2 py-1.5 text-[10px] text-amber-900 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-100">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              <span>
                Signing certificate differs from this install. Review details before updating to protect local data.
              </span>
            </div>
          )}
          <div className="flex items-center gap-2 pt-1.5">
            <button
              type="button"
              onClick={onUpdateNow}
              className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--jarvis-accent)] px-3 text-[11px] font-semibold text-white transition-opacity hover:opacity-90"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Update Now</span>
            </button>
            <button
              type="button"
              onClick={onDismiss}
              className="inline-flex min-h-[34px] items-center justify-center rounded-xl border border-zinc-200 px-3 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/15 dark:text-zinc-300 dark:hover:bg-white/10"
            >
              Later
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { GITHUB_RELEASES_API_URL } from "../../constants/jarvisDefaults";
import {
  isNativeAndroid as checkIsNativeAndroid,
  isNativeIos as checkIsNativeIos,
} from "../../services/platform/devicePlatform";
import {
  assertValidHttpsUpdateUrl,
  cancelApkUpdateDownload,
  canRequestApkInstallPermission,
  checkForAppUpdate,
  downloadAndVerifyApkUpdate,
  getInstalledAppInfo,
  installVerifiedApkUpdate,
  openApkInstallPermissionSettings,
  openExternalUpdatePage,
  subscribeUpdateDownloadProgress,
  subscribeUpdateInstallStatus,
  type InstalledAppInfo,
  type UpdateDownloadProgressEvent,
} from "../../services/appUpdateService";
import {
  getAppUpdateSettings,
  saveAppUpdateSettings,
} from "../../services/localAccountStore";
import type { AppUpdateManifest, AppUpdateStatus } from "../../types/jarvis";
import {
  UI_ALERT_ERR,
  UI_ALERT_OK,
  UI_ALERT_WARN,
  UI_BTN_ACCENT_SOFT,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_CARD,
  UI_INPUT_SM,
  UI_INSET,
  UI_LABEL,
} from "./uiTokens";

interface AppUpdatePanelProps {
  uid: string;
}

export function AppUpdatePanel({ uid }: AppUpdatePanelProps) {
  const [installed, setInstalled] = useState<InstalledAppInfo | null>(null);
  const [settings, setSettings] = useState(() => getAppUpdateSettings(uid));
  const [customUrlInput, setCustomUrlInput] = useState(
    () => getAppUpdateSettings(uid).customManifestUrl
  );
  const [status, setStatus] = useState<AppUpdateStatus>("idle");
  const [manifest, setManifest] = useState<AppUpdateManifest | null>(null);
  const [progress, setProgress] = useState<UpdateDownloadProgressEvent | null>(
    null
  );
  const [installPermissionGranted, setInstallPermissionGranted] = useState<
    boolean | null
  >(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isNativeAndroid = checkIsNativeAndroid();
  const isNativeIos = checkIsNativeIos();

  useEffect(() => {
    const loaded = getAppUpdateSettings(uid);
    setSettings(loaded);
    setCustomUrlInput(loaded.customManifestUrl);
    void getInstalledAppInfo().then(setInstalled);
    if (isNativeAndroid) {
      void canRequestApkInstallPermission().then(setInstallPermissionGranted);
    }
  }, [uid, isNativeAndroid]);

  useEffect(() => {
    if (!isNativeAndroid) return;
    let removeProgress: (() => Promise<void>) | undefined;
    let removeInstall: (() => Promise<void>) | undefined;

    void subscribeUpdateDownloadProgress((ev) => {
      setProgress(ev);
    }).then((fn) => {
      removeProgress = fn;
    });

    void subscribeUpdateInstallStatus((ev) => {
      if (ev.state === "awaiting_confirmation") {
        setStatus("awaiting_confirmation");
        setMessage("Confirm the system update prompt to upgrade JARVIS.");
      } else if (ev.state === "installed") {
        setStatus("up_to_date");
        setMessage("JARVIS updated successfully.");
      } else if (ev.state === "cancelled") {
        setStatus("ready_to_install");
        setMessage("Installation prompt was dismissed. You can install when ready.");
      } else if (ev.state === "error") {
        setStatus("error");
        setError(ev.message || "Android package installation failed.");
      }
    }).then((fn) => {
      removeInstall = fn;
    });

    return () => {
      void removeProgress?.();
      void removeInstall?.();
    };
  }, [isNativeAndroid]);

  const handleSaveSettings = (patch: Partial<typeof settings>) => {
    const next = saveAppUpdateSettings(uid, patch);
    setSettings(next);
  };

  const handleCheckUpdates = async () => {
    setError(null);
    setMessage(null);
    setManifest(null);
    setProgress(null);

    try {
      const trimmedUrl = customUrlInput.trim();
      if (trimmedUrl) {
        assertValidHttpsUpdateUrl(trimmedUrl);
      }
      handleSaveSettings({ customManifestUrl: trimmedUrl });

      setStatus("checking");
      const result = await checkForAppUpdate(uid, {
        overrideUrl: trimmedUrl || undefined,
      });
      setInstalled(result.installed);
      setManifest(result.latest);
      setSettings(getAppUpdateSettings(uid));
      setStatus(result.updateAvailable ? "update_available" : "up_to_date");
      setMessage(result.message);
    } catch (err) {
      setStatus("error");
      setError(
        err instanceof Error ? err.message : "Failed to check for updates."
      );
    }
  };

  const handleDownloadAndVerify = async () => {
    if (!manifest) return;
    setError(null);
    setMessage(null);
    setProgress({
      downloadedBytes: 0,
      totalBytes: manifest.fileSizeBytes || 0,
      percent: 0,
    });
    setStatus("downloading");

    try {
      const verified = await downloadAndVerifyApkUpdate(manifest);
      setStatus("verifying");
      const hasPermission = await canRequestApkInstallPermission();
      setInstallPermissionGranted(hasPermission);
      setStatus(hasPermission ? "ready_to_install" : "awaiting_permission");
      setMessage(
        `Verified APK v${verified.archiveVersionName || manifest.versionName} (SHA-256 matched, signing cert checked). Ready to install.`
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to download or verify APK.";
      if (msg.toLowerCase().includes("cancelled")) {
        setStatus("cancelled");
        setMessage("Update download cancelled.");
      } else {
        setStatus("error");
        setError(msg);
      }
    }
  };

  const handleCancelDownload = async () => {
    await cancelApkUpdateDownload();
    setStatus("cancelled");
    setProgress(null);
    setMessage("Update download cancelled.");
  };

  const handleInstall = async () => {
    setError(null);
    setMessage(null);
    try {
      const hasPermission = await canRequestApkInstallPermission();
      setInstallPermissionGranted(hasPermission);
      if (!hasPermission) {
        setStatus("awaiting_permission");
        await openApkInstallPermissionSettings();
        return;
      }
      setStatus("installing");
      const res = await installVerifiedApkUpdate();
      if (res.status === "awaiting_permission") {
        setStatus("awaiting_permission");
        setMessage(
          res.message || "Enable 'Install unknown apps' for JARVIS and return here."
        );
      } else {
        setStatus("awaiting_confirmation");
        setMessage("Confirm the Android installer prompt to upgrade JARVIS.");
      }
    } catch (err) {
      setStatus("error");
      setError(err instanceof Error ? err.message : "Unable to start installation.");
    }
  };

  const formatMb = (bytes: number) =>
    `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

  return (
    <div className="space-y-4">
      <div className={`${UI_CARD} space-y-2.5`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-zinc-900 dark:text-white">
              Installed Version
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 break-words">
              {installed
                ? `v${installed.versionName} (build ${installed.versionCode}) · ${installed.packageName}`
                : "Reading installed build metadata..."}
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--jarvis-accent)]/25 bg-[var(--jarvis-accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--jarvis-accent-text)]">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>
              {isNativeIos
                ? installed?.installChannel === "testflight"
                  ? "TestFlight Build"
                  : installed?.installChannel === "appstore"
                    ? "App Store Build"
                    : "iOS Build"
                : "SHA-256 + Cert Verified"}
            </span>
          </span>
        </div>

        {installed?.systemVersion && isNativeIos ? (
          <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
            iOS {installed.systemVersion} · Channel: {installed.installChannel || "adhoc"}
          </p>
        ) : null}

        {installed?.signingCertSha256 ? (
          <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 break-all">
            Signer Digest: {installed.signingCertSha256.slice(0, 16)}…
            {installed.signingCertSha256.slice(-8)}
          </p>
        ) : null}

        {settings.lastCheckedAtMs ? (
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            Last checked:{" "}
            {new Date(settings.lastCheckedAtMs).toLocaleString()}
          </p>
        ) : null}
      </div>

      {isNativeIos && (
        <div className={`${UI_CARD} space-y-2.5 text-xs text-zinc-700 dark:text-zinc-300`}>
          <p className="font-semibold text-zinc-900 dark:text-white">
            iOS Update Delivery
          </p>
          <p className="text-zinc-600 dark:text-zinc-400 leading-relaxed">
            iOS enforces Apple code-signing for upgrades. Check GitHub Releases in Safari to download a signed IPA build or update via TestFlight / your sideloading tool while keeping your local Keychain keys and vault intact.
          </p>
          <button
            type="button"
            onClick={() =>
              void openExternalUpdatePage(
                "https://github.com/ayanitqantech/JARVIS-MOBILE/releases"
              ).catch((err) =>
                setError(
                  err instanceof Error
                    ? err.message
                    : "Unable to open Releases page."
                )
              )
            }
            className={`${UI_BTN_ACCENT_SOFT} min-h-[42px] w-full font-semibold`}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>Open GitHub Releases in Safari</span>
          </button>
        </div>
      )}

      <div className={`${UI_CARD} space-y-3`}>
        <div>
          <label className={`${UI_LABEL} mb-1.5`}>
            Update Source URL (Optional HTTPS Manifest Override)
          </label>
          <input
            type="url"
            value={customUrlInput}
            onChange={(e) => setCustomUrlInput(e.target.value)}
            placeholder={GITHUB_RELEASES_API_URL}
            className={`${UI_INPUT_SM} min-h-[42px]`}
          />
          <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
            Leave empty to check official GitHub Releases (`ayanitqantech/JARVIS-MOBILE`). Only HTTPS endpoints are allowed.
          </p>
        </div>

        <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer">
          <span className="text-xs text-zinc-700 dark:text-zinc-300">
            Save auto-check preference on app launch
          </span>
          <input
            type="checkbox"
            checked={settings.autoCheckOnLaunch}
            onChange={(e) =>
              handleSaveSettings({ autoCheckOnLaunch: e.target.checked })
            }
            className="h-4 w-4 accent-[var(--jarvis-accent)]"
          />
        </label>

        <button
          type="button"
          disabled={status === "checking" || status === "downloading"}
          onClick={() => void handleCheckUpdates()}
          className={`${UI_BTN_PRIMARY} min-h-[44px] w-full`}
        >
          {status === "checking" ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
          <span>
            {status === "checking" ? "Checking Releases..." : "Check for Updates"}
          </span>
        </button>
      </div>

      {error && (
        <div className={`flex items-start gap-2 rounded-2xl border p-3.5 text-xs ${UI_ALERT_ERR}`}>
          <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {message && !error && (
        <div className={`flex items-start gap-2 rounded-2xl border p-3.5 text-xs ${UI_ALERT_OK}`}>
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span className="break-words">{message}</span>
        </div>
      )}

      {manifest && (status === "update_available" || status === "downloading" || status === "verifying" || status === "ready_to_install" || status === "awaiting_permission" || status === "awaiting_confirmation" || status === "installing" || status === "cancelled") && (
        <div className={`${UI_CARD} border-[var(--jarvis-accent)]/30 dark:border-[var(--jarvis-accent)]/30 space-y-3`}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-zinc-900 dark:text-white">
                JARVIS v{manifest.versionName} (Build {manifest.versionCode})
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 break-words">
                {manifest.apkFileName}
                {manifest.fileSizeBytes
                  ? ` · ${formatMb(manifest.fileSizeBytes)}`
                  : ""}
              </p>
            </div>
            <span className="shrink-0 rounded-lg bg-[var(--jarvis-accent-soft)] px-2 py-1 text-[10px] font-medium text-[var(--jarvis-accent-text)]">
              Update Available
            </span>
          </div>

          {manifest.releaseNotes && (
            <div className={`${UI_INSET} p-3 text-xs text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap max-h-36 overflow-y-auto`}>
              {manifest.releaseNotes}
            </div>
          )}

          <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 break-all">
            Expected SHA-256: {manifest.sha256}
          </p>

          {status === "downloading" && progress && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--jarvis-accent-text)]">
                <span>Downloading & verifying checksum...</span>
                <span>
                  {progress.percent >= 0
                    ? `${progress.percent}%`
                    : formatMb(progress.downloadedBytes)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
                <div
                  className="h-full bg-[var(--jarvis-accent)] transition-all"
                  style={{
                    width: `${progress.percent >= 0 ? progress.percent : 35}%`,
                  }}
                />
              </div>
              <button
                type="button"
                onClick={() => void handleCancelDownload()}
                className={`${UI_BTN_SECONDARY} min-h-[38px] w-full`}
              >
                Cancel Download
              </button>
            </div>
          )}

          {!isNativeAndroid ? (
            <div className={`rounded-xl border p-3 text-xs space-y-2 ${UI_ALERT_WARN}`}>
              <p>
                {isNativeIos
                  ? "iOS prevents direct in-app package installation. Open GitHub Releases in Safari to access signed iOS release artifacts."
                  : "Direct APK verification & Android PackageInstaller upgrades run inside the installed Android APK."}
              </p>
              <button
                type="button"
                onClick={() =>
                  void openExternalUpdatePage(
                    isNativeIos
                      ? "https://github.com/ayanitqantech/JARVIS-MOBILE/releases"
                      : manifest.apkDownloadUrl
                  ).catch((err) =>
                    setError(
                      err instanceof Error
                        ? err.message
                        : "Unable to open release link."
                    )
                  )
                }
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--jarvis-accent-text)] underline"
              >
                <span>
                  {isNativeIos
                    ? "Open Releases in Safari"
                    : "Open Verified APK Release Link"}
                </span>
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {(status === "update_available" || status === "cancelled") && (
                <button
                  type="button"
                  onClick={() => void handleDownloadAndVerify()}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
                >
                  <Download className="h-4 w-4" />
                  <span>Download & Verify Update APK</span>
                </button>
              )}

              {(status === "awaiting_permission" ||
                installPermissionGranted === false) && (
                <div className={`rounded-xl border p-3 text-xs space-y-2 ${UI_ALERT_WARN}`}>
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      Android requires &quot;Allow from this source&quot; permission to install verified APK updates while keeping all your saved data.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void openApkInstallPermissionSettings()}
                    className="min-h-[38px] w-full rounded-xl border border-amber-300/60 bg-amber-100 text-xs font-semibold text-amber-900 dark:border-amber-300/30 dark:bg-amber-500/20 dark:text-amber-100"
                  >
                    Grant Install Unknown Apps Permission
                  </button>
                </div>
              )}

              {(status === "ready_to_install" ||
                status === "awaiting_permission" ||
                status === "awaiting_confirmation") && (
                <button
                  type="button"
                  onClick={() => void handleInstall()}
                  className={`${UI_BTN_PRIMARY} min-h-[44px] w-full`}
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span>Install Update (Preserves App Data)</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

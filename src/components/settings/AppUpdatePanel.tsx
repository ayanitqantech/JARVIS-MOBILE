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
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-white">Installed Version</p>
            <p className="text-xs text-slate-400">
              {installed
                ? `v${installed.versionName} (build ${installed.versionCode}) · ${installed.packageName}`
                : "Reading installed build metadata..."}
            </p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-lg border border-sky-400/25 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-200">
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
          <p className="text-[11px] font-mono text-slate-400">
            iOS {installed.systemVersion} · Channel: {installed.installChannel || "adhoc"}
          </p>
        ) : null}

        {installed?.signingCertSha256 ? (
          <p className="text-[11px] font-mono text-slate-400 break-all">
            Signer Digest: {installed.signingCertSha256.slice(0, 16)}…
            {installed.signingCertSha256.slice(-8)}
          </p>
        ) : null}

        {settings.lastCheckedAtMs ? (
          <p className="text-[11px] text-slate-500">
            Last checked:{" "}
            {new Date(settings.lastCheckedAtMs).toLocaleString()}
          </p>
        ) : null}
      </div>

      {isNativeIos && (
        <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-2.5 text-xs text-slate-300">
          <p className="font-semibold text-white">iOS Update Delivery</p>
          <p className="text-slate-400 leading-relaxed">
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
            className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-sky-400/30 bg-sky-500/15 px-4 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 transition-colors"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>Open GitHub Releases in Safari</span>
          </button>
        </div>
      )}

      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3">
        <div>
          <label className="block text-xs font-medium text-slate-200 mb-1.5">
            Update Source URL (Optional HTTPS Manifest Override)
          </label>
          <input
            type="url"
            value={customUrlInput}
            onChange={(e) => setCustomUrlInput(e.target.value)}
            placeholder={GITHUB_RELEASES_API_URL}
            className="min-h-[42px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
          <p className="mt-1.5 text-[11px] text-slate-400">
            Leave empty to check official GitHub Releases (`ayanitqantech/JARVIS-MOBILE`). Only HTTPS endpoints are allowed.
          </p>
        </div>

        <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer">
          <span className="text-xs text-slate-300">
            Save auto-check preference on app launch
          </span>
          <input
            type="checkbox"
            checked={settings.autoCheckOnLaunch}
            onChange={(e) =>
              handleSaveSettings({ autoCheckOnLaunch: e.target.checked })
            }
            className="h-4 w-4 accent-sky-400"
          />
        </label>

        <button
          type="button"
          disabled={status === "checking" || status === "downloading"}
          onClick={() => void handleCheckUpdates()}
          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60 transition-colors"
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
        <div className="flex items-start gap-2 rounded-2xl border border-rose-400/30 bg-rose-500/10 p-3.5 text-xs text-rose-200">
          <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {message && !error && (
        <div className="flex items-start gap-2 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span className="break-words">{message}</span>
        </div>
      )}

      {manifest && (status === "update_available" || status === "downloading" || status === "verifying" || status === "ready_to_install" || status === "awaiting_permission" || status === "awaiting_confirmation" || status === "installing" || status === "cancelled") && (
        <div className="rounded-2xl border border-sky-400/25 bg-[#081326] p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-white">
                JARVIS v{manifest.versionName} (Build {manifest.versionCode})
              </p>
              <p className="text-[11px] text-slate-400">
                {manifest.apkFileName}
                {manifest.fileSizeBytes
                  ? ` · ${formatMb(manifest.fileSizeBytes)}`
                  : ""}
              </p>
            </div>
            <span className="rounded-lg bg-sky-500/15 px-2 py-1 text-[10px] font-medium text-sky-200">
              Update Available
            </span>
          </div>

          {manifest.releaseNotes && (
            <div className="rounded-xl border border-white/8 bg-[#040B18] p-3 text-xs text-slate-300 whitespace-pre-wrap max-h-36 overflow-y-auto">
              {manifest.releaseNotes}
            </div>
          )}

          <p className="text-[11px] font-mono text-slate-400 break-all">
            Expected SHA-256: {manifest.sha256}
          </p>

          {status === "downloading" && progress && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-sky-200">
                <span>Downloading & verifying checksum...</span>
                <span>
                  {progress.percent >= 0
                    ? `${progress.percent}%`
                    : formatMb(progress.downloadedBytes)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-sky-400 transition-all"
                  style={{
                    width: `${progress.percent >= 0 ? progress.percent : 35}%`,
                  }}
                />
              </div>
              <button
                type="button"
                onClick={() => void handleCancelDownload()}
                className="min-h-[38px] w-full rounded-xl border border-white/15 bg-white/5 text-xs font-medium text-slate-200 hover:bg-white/10"
              >
                Cancel Download
              </button>
            </div>
          )}

          {!isNativeAndroid ? (
            <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-2">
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
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300 underline"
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
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors"
                >
                  <Download className="h-4 w-4" />
                  <span>Download & Verify Update APK</span>
                </button>
              )}

              {(status === "awaiting_permission" ||
                installPermissionGranted === false) && (
                <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      Android requires &quot;Allow from this source&quot; permission to install verified APK updates while keeping all your saved data.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void openApkInstallPermissionSettings()}
                    className="min-h-[38px] w-full rounded-xl border border-amber-300/30 bg-amber-500/20 text-xs font-semibold text-amber-100"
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
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors"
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

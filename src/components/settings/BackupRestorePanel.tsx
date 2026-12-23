import {
  CheckCircle2,
  Cloud,
  Download,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  exportLocalEncryptedBackup,
  fetchDriveBackupList,
  removeDriveBackup,
  restoreFromDriveBackup,
  restoreFromEncryptedEnvelope,
  uploadEncryptedBackupToDrive,
} from "../../services/backup/backupService";
import {
  clearGoogleDriveToken,
  connectGoogleDriveExplicit,
  getGoogleDriveConnectionState,
} from "../../services/backup/googleDriveAuth";
import { parseEncryptedEnvelopeFile } from "../../services/backup/localFileDestination";
import type { DriveBackupEntry } from "../../services/backup/types";
import { getBackupHistory } from "../../services/localAccountStore";
import { isNativeIos } from "../../services/platform/devicePlatform";
import { formatBytesCompact } from "../../services/storageBudgetService";
import type { BackupMetadataRecord } from "../../types/jarvis";
import {
  UI_ALERT_ERR,
  UI_ALERT_OK,
  UI_ALERT_WARN,
  UI_BTN_ACCENT_SOFT,
  UI_BTN_DANGER_SOFT,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_CARD,
  UI_DIALOG,
  UI_INPUT,
  UI_INSET,
  UI_LABEL,
} from "./uiTokens";

interface BackupRestorePanelProps {
  uid: string;
  isAnonymous: boolean;
  onRestoreComplete?: () => void;
}

export function BackupRestorePanel({
  uid,
  isAnonymous,
  onRestoreComplete,
}: BackupRestorePanelProps) {
  const [passphrase, setPassphrase] = useState("");
  const [driveState, setDriveState] = useState(() =>
    getGoogleDriveConnectionState(uid)
  );
  const [driveBackups, setDriveBackups] = useState<DriveBackupEntry[]>([]);
  const [localHistory, setLocalHistory] = useState<BackupMetadataRecord[]>(() =>
    getBackupHistory(uid)
  );
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [confirmDeleteDriveFile, setConfirmDeleteDriveFile] =
    useState<DriveBackupEntry | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshState = useCallback(async () => {
    const conn = getGoogleDriveConnectionState(uid);
    setDriveState(conn);
    setLocalHistory(getBackupHistory(uid));
    if (conn.connected) {
      try {
        const list = await fetchDriveBackupList(uid);
        setDriveBackups(list);
      } catch (err) {
        setFeedback({
          ok: false,
          text:
            err instanceof Error
              ? err.message
              : "Unable to load Google Drive backups.",
        });
      }
    } else {
      setDriveBackups([]);
    }
  }, [uid]);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const handleConnectDrive = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await connectGoogleDriveExplicit(uid);
      setFeedback({
        ok: true,
        text: "Google Drive connected with app-scoped permission (drive.file).",
      });
      await refreshState();
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : "Google Drive authorization failed.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnectDrive = () => {
    clearGoogleDriveToken();
    setDriveBackups([]);
    setDriveState(getGoogleDriveConnectionState(uid));
    setFeedback({ ok: true, text: "Google Drive session disconnected." });
  };

  const handleDriveUpload = async (forceDuplicate = false) => {
    if (!passphrase.trim()) {
      setFeedback({
        ok: false,
        text: "Enter an encryption passphrase (6+ chars) before creating a backup.",
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await uploadEncryptedBackupToDrive({
        uid,
        passphrase,
        forceDuplicate,
      });
      if (res.skippedDuplicate) {
        setFeedback({
          ok: true,
          text: "No changes since your last Google Drive backup (identical SHA-256 content hash).",
        });
      } else {
        setFeedback({
          ok: true,
          text: `Encrypted backup "${res.entry?.name}" uploaded to Google Drive.`,
        });
      }
      await refreshState();
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : "Failed to upload backup to Google Drive.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDriveRestore = async (entry: DriveBackupEntry) => {
    if (!passphrase.trim()) {
      setFeedback({
        ok: false,
        text: "Enter the backup passphrase above to decrypt and verify integrity.",
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await restoreFromDriveBackup({
        uid,
        fileId: entry.fileId,
        passphrase,
      });
      const reenterNote =
        res.missingCredentialsFor.length > 0
          ? ` Note: API secrets are excluded from backups — re-enter: ${res.missingCredentialsFor.join(", ")}.`
          : "";
      setFeedback({
        ok: true,
        text: `Verified SHA-256 and restored ${res.restoredMemories} local memory item(s) and preferences.${reenterNote}`,
      });
      onRestoreComplete?.();
      await refreshState();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Drive restore failed.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLocalExport = async () => {
    if (!passphrase.trim()) {
      setFeedback({
        ok: false,
        text: "Enter an encryption passphrase (6+ chars) before exporting.",
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await exportLocalEncryptedBackup({
        uid,
        passphrase,
        destination: "personal_pc",
        forceDuplicate: true,
      });
      setFeedback({
        ok: true,
        text: `Encrypted backup saved (${res.fileName}). Keep it on your Personal PC or local storage.`,
      });
      setLocalHistory(getBackupHistory(uid));
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Local backup export failed.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLocalImportFile = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!passphrase.trim()) {
      setFeedback({
        ok: false,
        text: "Enter the backup passphrase above before selecting a backup file.",
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const envelope = await parseEncryptedEnvelopeFile(file);
      const res = await restoreFromEncryptedEnvelope({
        uid,
        envelope,
        passphrase,
      });
      const reenterNote =
        res.missingCredentialsFor.length > 0
          ? ` Note: API secrets are excluded from backups — re-enter: ${res.missingCredentialsFor.join(", ")}.`
          : "";
      setFeedback({
        ok: true,
        text: `Restored ${res.restoredMemories} memories and local preferences from "${file.name}".${reenterNote}`,
      });
      onRestoreComplete?.();
      setLocalHistory(getBackupHistory(uid));
    } catch (err) {
      setFeedback({
        ok: false,
        text:
          err instanceof Error ? err.message : "Failed to restore backup file.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className={`${UI_CARD} space-y-2.5 text-xs`}>
        <p className="text-sm font-semibold text-zinc-900 dark:text-white">
          Encrypted Personal Backup Scope
        </p>
        <p className="text-zinc-700 dark:text-zinc-300 leading-relaxed">
          Backups are encrypted on your device using PBKDF2-SHA256 + AES-256-GCM and bound to your Firebase UID.
        </p>
        <p className="text-zinc-500 dark:text-zinc-400">
          Included: local memories, custom instructions, neural &amp; voice preferences.
          Never included: AI API keys, OAuth tokens, or passphrases.
        </p>
        {isAnonymous && (
          <p className="text-amber-700 dark:text-amber-300">
            Guest session active: Backups created now are bound to this guest UID and cannot be restored into a different signed-up account later unless you link your account first.
          </p>
        )}
      </div>

      {/* Encryption Passphrase */}
      <div className={`${UI_CARD} space-y-2`}>
        <label htmlFor="backup-passphrase" className={UI_LABEL}>
          Backup Encryption Passphrase (6+ characters, never stored)
        </label>
        <input
          id="backup-passphrase"
          type="password"
          autoComplete="off"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          placeholder="Enter passphrase to encrypt or decrypt backup..."
          className={`${UI_INPUT} text-xs`}
        />
      </div>

      {feedback && (
        <div
          className={`flex items-start gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
            feedback.ok ? UI_ALERT_OK : UI_ALERT_ERR
          }`}
        >
          {feedback.ok ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          )}
          <span className="break-words">{feedback.text}</span>
        </div>
      )}

      {/* Google Drive Destination */}
      <div className={`${UI_CARD} space-y-3`}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <Cloud className="h-5 w-5 text-[var(--jarvis-accent)] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
                Google Drive
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                {driveState.connected
                  ? "Connected via separate drive.file OAuth (in-memory only)."
                  : "Authorize separately from your JARVIS login to store files in your own Drive."}
              </p>
            </div>
          </div>
          {driveState.connected ? (
            <button
              type="button"
              onClick={handleDisconnectDrive}
              className={`${UI_BTN_SECONDARY} min-h-[36px] shrink-0`}
            >
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !driveState.hasClientId}
              onClick={() => void handleConnectDrive()}
              className={`${UI_BTN_PRIMARY} min-h-[38px] shrink-0 px-3`}
            >
              Connect
            </button>
          )}
        </div>

        {isNativeIos() && !driveState.connected && !driveState.hasClientId && (
          <p className={`rounded-xl border px-3 py-2 text-[11px] leading-relaxed ${UI_ALERT_WARN}`}>
            Google Drive on iOS requires <code className="font-mono">VITE_GOOGLE_DRIVE_IOS_OAUTH_CLIENT_ID</code> in the build environment. You can always back up on iPhone using <span className="font-semibold">Encrypted File</span> below via the iOS Share Sheet / Files app.
          </p>
        )}

        {driveState.connected && (
          <>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDriveUpload(false)}
                className={`${UI_BTN_PRIMARY} flex-1 px-3`}
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>Upload Encrypted Backup</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void refreshState()}
                aria-label="Refresh Drive list"
                className={`${UI_BTN_SECONDARY} min-h-[42px] w-11 px-0`}
              >
                <RefreshCw className="h-4 w-4" />
              </button>
            </div>

            {driveBackups.length > 0 && (
              <div className="space-y-2 pt-1">
                <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Drive Backups for This Account
                </p>
                {driveBackups.map((entry) => (
                  <div
                    key={entry.fileId}
                    className={`${UI_INSET} p-3 text-xs space-y-2`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-zinc-900 dark:text-white truncate">
                        {entry.name}
                      </span>
                      <span className="shrink-0 text-[11px] text-zinc-500 dark:text-zinc-400">
                        {formatBytesCompact(entry.sizeBytes)}
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDriveRestore(entry)}
                        className={`${UI_BTN_ACCENT_SOFT} min-h-[36px] flex-1 rounded-lg`}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Restore</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDeleteDriveFile(entry)}
                        aria-label={`Delete ${entry.name}`}
                        className={`${UI_BTN_DANGER_SOFT} min-h-[36px] w-10 rounded-lg px-0`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Personal PC / Encrypted File Destination */}
      <div className={`${UI_CARD} space-y-3`}>
        <div className="flex items-start gap-2.5">
          <HardDrive className="h-5 w-5 text-[var(--jarvis-accent)] shrink-0 mt-0.5" />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
              {isNativeIos()
                ? "iOS Files & Encrypted Backup"
                : "Personal PC & Encrypted File"}
            </h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {isNativeIos()
                ? "Export or restore encrypted .jarvis-backup.json snapshots using the iOS Share Sheet, Files app, or AirDrop without cloud sign-in."
                : "Export or restore encrypted `.jarvis-backup.json` snapshots to transfer via USB/LAN/Personal PC without cloud sign-in."}
            </p>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={handleLocalImportFile}
        />

        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleLocalExport()}
            className={`${UI_BTN_ACCENT_SOFT} min-h-[42px] flex-1`}
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export File</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className={`${UI_BTN_SECONDARY} min-h-[42px] flex-1`}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Restore File</span>
          </button>
        </div>
      </div>

      {/* Recent Local Metadata */}
      {localHistory.length > 0 && (
        <div className={`${UI_CARD} space-y-2`}>
          <h3 className="text-xs font-semibold text-zinc-900 dark:text-white">
            Recent Backup History (This Device)
          </h3>
          {localHistory.slice(0, 5).map((rec) => (
            <div
              key={rec.backupId}
              className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400 border-t border-zinc-200 dark:border-white/8 pt-2"
            >
              <span className="truncate text-zinc-700 dark:text-zinc-300">
                {rec.fileName}
              </span>
              <span className="shrink-0">
                {rec.destination === "google_drive" ? "Drive" : "File"} ·{" "}
                {rec.memoryCount} mem
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Explicit Confirmation before deleting from Google Drive */}
      {confirmDeleteDriveFile && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 dark:bg-black/75 backdrop-blur-sm p-4 pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <div className={`w-full max-w-[400px] ${UI_DIALOG} space-y-4`}>
            <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-white">
              Delete Backup from Google Drive?
            </h2>
            <p className="text-xs text-zinc-600 dark:text-zinc-300 break-words">
              This will permanently remove &ldquo;{confirmDeleteDriveFile.name}&rdquo; from your Google Drive backups folder.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteDriveFile(null)}
                className={`${UI_BTN_SECONDARY} min-h-[42px] flex-1`}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = confirmDeleteDriveFile;
                  setConfirmDeleteDriveFile(null);
                  setBusy(true);
                  try {
                    await removeDriveBackup(uid, target.fileId);
                    setFeedback({
                      ok: true,
                      text: `Deleted "${target.name}" from Google Drive.`,
                    });
                    await refreshState();
                  } catch (err) {
                    setFeedback({
                      ok: false,
                      text:
                        err instanceof Error
                          ? err.message
                          : "Unable to delete backup.",
                    });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="min-h-[42px] flex-1 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white transition-colors"
              >
                Delete Backup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

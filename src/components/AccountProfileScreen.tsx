import {
  AlertTriangle,
  ArrowLeft,
  Check,
  LogOut,
  ShieldCheck,
  Trash2,
  UserPlus,
  UserRound,
} from "lucide-react";
import { useState } from "react";
import {
  APP_NAME,
  COMPANY_ATTRIBUTION,
} from "../constants/jarvisDefaults";
import type { AccountDeletionReport, AuthenticatedUser } from "../types/jarvis";

interface AccountProfileScreenProps {
  user: AuthenticatedUser;
  displayName: string;
  onUpdateDisplayName: (nextName: string) => Promise<void>;
  onStartUpgrade: () => void;
  onLogout: () => Promise<void>;
  onDeleteAccount?: (confirmationText: string) => Promise<AccountDeletionReport>;
  onBack: () => void;
}

export function AccountProfileScreen({
  user,
  displayName,
  onUpdateDisplayName,
  onStartUpgrade,
  onLogout,
  onDeleteAccount,
  onBack,
}: AccountProfileScreenProps) {
  const [draftName, setDraftName] = useState(displayName || user.displayName);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteReport, setDeleteReport] = useState<AccountDeletionReport | null>(null);

  const initials = (draftName || user.email || "G")
    .trim()
    .slice(0, 2)
    .toUpperCase();

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftName.trim() || saving) return;
    setSaving(true);
    try {
      await onUpdateDisplayName(draftName.trim());
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1600);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!onDeleteAccount || deleting) return;
    setDeleting(true);
    setDeleteReport(null);
    try {
      const report = await onDeleteAccount(confirmText);
      setDeleteReport(report);
      if (report.ok) {
        setDeleteDialogOpen(false);
        setConfirmText("");
      }
    } finally {
      setDeleting(false);
    }
  };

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
          Account Profile
        </h1>

        <div className="w-11 shrink-0" aria-hidden="true" />
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-5 pb-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-bottom)))]">
        <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-between gap-6">
          <div className="space-y-4">
            <div className="flex items-center gap-4 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-[#171a22]">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[var(--jarvis-accent)]/12 font-display text-lg font-bold text-[var(--jarvis-accent)] dark:bg-[var(--jarvis-accent)]/25 dark:text-[var(--jarvis-accent-text)]">
                {initials}
              </div>
              <div className="min-w-0">
                <p className="font-display text-base font-semibold text-zinc-950 dark:text-white truncate">
                  {displayName || user.displayName}
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                  {user.isAnonymous ? "Guest session (temporary)" : user.email}
                </p>
                {user.isAnonymous ? (
                  <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-[var(--jarvis-accent)] dark:text-[var(--jarvis-accent-text)]">
                    <UserRound className="h-3.5 w-3.5" />
                    <span>Guest Mode</span>
                  </p>
                ) : (
                  <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Verified Cloud Account</span>
                  </p>
                )}
              </div>
            </div>

            {user.isAnonymous && (
              <div className="rounded-2xl border border-[var(--jarvis-accent)]/25 bg-[var(--jarvis-accent-soft)] p-4 space-y-3">
                <div>
                  <h2 className="font-display text-sm font-semibold text-zinc-950 dark:text-white">
                    Save Your Guest Account
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                    Sign up with an email and password to link this guest session. Your chat history, personalization, and preferences will stay intact.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onStartUpgrade}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--jarvis-accent)] text-xs font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] transition-colors"
                >
                  <UserPlus className="h-4 w-4" />
                  <span>Sign Up</span>
                </button>
              </div>
            )}

            <form
              onSubmit={handleSave}
              className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-3 dark:border-white/10 dark:bg-[#171a22]"
            >
              <label
                htmlFor="profile-display-name"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Display Name
              </label>
              <input
                id="profile-display-name"
                type="text"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-950 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#0F1115] dark:text-white"
              />
              <div className="flex items-center justify-end gap-3">
                {saved && (
                  <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300">
                    <Check className="h-3.5 w-3.5" />
                    <span>Updated</span>
                  </span>
                )}
                <button
                  type="submit"
                  disabled={saving || !draftName.trim()}
                  className="min-h-[42px] rounded-xl bg-[var(--jarvis-accent)] px-4 text-xs font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-50 transition-colors"
                >
                  {saving ? "Saving..." : "Save Profile"}
                </button>
              </div>
            </form>

            <div className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-2 text-xs dark:border-white/10 dark:bg-[#171a22]">
              <div className="flex justify-between gap-3">
                <span className="text-zinc-500 dark:text-zinc-400">Permanent UID</span>
                <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate max-w-[200px]">
                  {user.uid}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-zinc-500 dark:text-zinc-400">Data Isolation</span>
                <span className="text-zinc-800 dark:text-zinc-200">
                  {user.isAnonymous ? "Private to guest UID" : "Private to this account"}
                </span>
              </div>
              <p className="pt-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                Logging out or uninstalling {APP_NAME} never deletes your cloud-stored data. Sign back in with the same account to restore supported data.
              </p>
            </div>

            <button
              type="button"
              onClick={onLogout}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-800 hover:bg-zinc-50 dark:border-white/12 dark:bg-[#171a22] dark:text-zinc-100 dark:hover:bg-[#1e222d] transition-colors"
            >
              <LogOut className="h-4 w-4" />
              <span>Log out</span>
            </button>

            {onDeleteAccount && (
              <div className="rounded-2xl border border-rose-200/80 bg-rose-50/70 p-4 space-y-3 dark:border-rose-400/20 dark:bg-rose-500/5">
                <div className="space-y-1">
                  <p className="font-display text-sm font-semibold text-rose-800 dark:text-rose-200">
                    Permanent Account Deletion
                  </p>
                  <p className="text-xs leading-relaxed text-rose-700/90 dark:text-rose-300/90">
                    Removes your cloud profile, synced memories, instructions, voice settings, automations, chat threads, local device cache, stored API keys, and authentication account. This cannot be undone.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmText("");
                    setDeleteReport(null);
                    setDeleteDialogOpen(true);
                  }}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-rose-300 bg-white px-4 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200 dark:hover:bg-rose-500/25 transition-colors"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>Delete Account Permanently</span>
                </button>
              </div>
            )}
          </div>

          <div className="text-center text-xs text-zinc-400 dark:text-zinc-500 space-y-1">
            <p className="font-medium text-zinc-700 dark:text-zinc-300">{APP_NAME}</p>
            <p>{COMPANY_ATTRIBUTION}</p>
          </div>
        </div>
      </div>

      {deleteDialogOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-sm p-4 pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <div className="w-full max-w-[420px] max-h-[85dvh] overflow-y-auto rounded-3xl border border-zinc-200 bg-white p-5 space-y-4 shadow-xl dark:border-white/12 dark:bg-[#171a22]">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                  Delete Account Permanently?
                </h2>
                <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                  Type <span className="font-mono font-semibold text-rose-600 dark:text-rose-300">DELETE</span> to confirm permanent removal of your account and cloud data.
                </p>
              </div>
            </div>

            <input
              type="text"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder='Type "DELETE" to confirm'
              autoComplete="off"
              className="min-h-[44px] w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 font-mono text-sm text-zinc-950 focus:border-rose-500 focus:outline-none dark:border-white/12 dark:bg-[#0F1115] dark:text-white"
            />

            {deleteReport && !deleteReport.ok && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-1 text-xs text-amber-800 dark:border-amber-400/25 dark:bg-amber-500/10 dark:text-amber-200">
                <p className="font-semibold">
                  Deletion did not complete fully ({deleteReport.failedSteps.length} issue{deleteReport.failedSteps.length === 1 ? "" : "s"}).
                </p>
                {deleteReport.requiresRecentLogin && (
                  <p>
                    Please sign out, sign back in to confirm your identity, and retry deleting the authentication account.
                  </p>
                )}
                {deleteReport.failedSteps.map((step, idx) => (
                  <p key={idx} className="text-[11px] opacity-90">
                    • {step.step}: {step.reason}
                  </p>
                ))}
              </div>
            )}

            <div className="flex gap-3">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteDialogOpen(false)}
                className="min-h-[44px] flex-1 rounded-xl border border-zinc-200 bg-zinc-100 text-sm font-medium text-zinc-800 hover:bg-zinc-200 dark:border-white/12 dark:bg-white/6 dark:text-zinc-200 dark:hover:bg-white/12"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting || confirmText.trim() !== "DELETE"}
                onClick={() => void handleConfirmDelete()}
                className="min-h-[44px] flex-1 rounded-xl bg-rose-600 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deleting ? "Deleting..." : "Delete Forever"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

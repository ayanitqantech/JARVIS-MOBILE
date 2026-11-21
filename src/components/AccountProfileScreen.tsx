import {
  ArrowLeft,
  Check,
  LogOut,
  ShieldCheck,
  UserPlus,
  UserRound,
} from "lucide-react";
import { useState } from "react";
import {
  APP_NAME,
  COMPANY_ATTRIBUTION,
} from "../constants/jarvisDefaults";
import type { AuthenticatedUser } from "../types/jarvis";

interface AccountProfileScreenProps {
  user: AuthenticatedUser;
  displayName: string;
  onUpdateDisplayName: (nextName: string) => Promise<void>;
  onStartUpgrade: () => void;
  onLogout: () => Promise<void>;
  onBack: () => void;
}

export function AccountProfileScreen({
  user,
  displayName,
  onUpdateDisplayName,
  onStartUpgrade,
  onLogout,
  onBack,
}: AccountProfileScreenProps) {
  const [draftName, setDraftName] = useState(displayName || user.displayName);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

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
          Account Profile
        </h1>

        <div className="w-11 shrink-0" aria-hidden="true" />
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-5 pb-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-bottom)))] flex flex-col justify-between gap-6">
        <div className="space-y-5">
          <div className="flex items-center gap-4 rounded-2xl border border-white/10 bg-[#081326] p-4">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-sky-500/20 font-display text-lg font-bold text-sky-200">
              {initials}
            </div>
            <div className="min-w-0">
              <p className="font-display text-base font-semibold text-white truncate">
                {displayName || user.displayName}
              </p>
              <p className="text-xs text-slate-400 truncate">
                {user.isAnonymous ? "Guest session (temporary)" : user.email}
              </p>
              {user.isAnonymous ? (
                <p className="mt-1 inline-flex items-center gap-1 text-xs text-sky-300">
                  <UserRound className="h-3.5 w-3.5" />
                  <span>Guest Mode</span>
                </p>
              ) : (
                <p className="mt-1 inline-flex items-center gap-1 text-xs text-emerald-300">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>Verified Account</span>
                </p>
              )}
            </div>
          </div>

          {user.isAnonymous && (
            <div className="rounded-2xl border border-sky-400/30 bg-sky-500/10 p-4 space-y-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  Save Your Guest Account
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">
                  Sign up with an email and password to link this guest session. Your chat history, personalization, and preferences will stay intact.
                </p>
              </div>
              <button
                type="button"
                onClick={onStartUpgrade}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-sky-500 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors"
              >
                <UserPlus className="h-4 w-4" />
                <span>Sign Up</span>
              </button>
            </div>
          )}

          <form
            onSubmit={handleSave}
            className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3"
          >
            <label
              htmlFor="profile-display-name"
              className="block text-xs font-medium text-slate-300"
            >
              Display Name
            </label>
            <input
              id="profile-display-name"
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
            />
            <div className="flex items-center justify-end gap-3">
              {saved && (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
                  <Check className="h-3.5 w-3.5" />
                  <span>Updated</span>
                </span>
              )}
              <button
                type="submit"
                disabled={saving || !draftName.trim()}
                className="min-h-[42px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
              >
                {saving ? "Saving..." : "Save Profile"}
              </button>
            </div>
          </form>

          <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-2 text-xs">
            <div className="flex justify-between gap-3">
              <span className="text-slate-400">Account ID</span>
              <span className="font-mono text-slate-200 truncate max-w-[180px]">
                {user.uid}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-400">Data Isolation</span>
              <span className="text-slate-200">
                {user.isAnonymous ? "Private to guest UID" : "Private to this account"}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-rose-400/30 bg-rose-500/10 px-4 text-sm font-medium text-rose-200 hover:bg-rose-500/20 transition-colors"
          >
            <LogOut className="h-4 w-4" />
            <span>Log Out</span>
          </button>
        </div>

        <div className="text-center text-xs text-slate-500 space-y-1">
          <p className="font-medium text-slate-300">{APP_NAME}</p>
          <p>{COMPANY_ATTRIBUTION}</p>
        </div>
      </div>
    </div>
  );
}

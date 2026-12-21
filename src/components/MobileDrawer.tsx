import {
  Info,
  LogOut,
  MessageSquarePlus,
  Monitor,
  Moon,
  Search,
  Settings,
  Sun,
  Trash2,
  UserCircle2,
  UserPlus,
  X,
} from "lucide-react";
import { useState } from "react";
import {
  APP_NAME,
  APP_SUBTITLE,
  COMPANY_ATTRIBUTION,
} from "../constants/jarvisDefaults";
import type { UiColorMode } from "../services/localAccountStore";
import type { AuthenticatedUser, ConversationThread } from "../types/jarvis";

interface MobileDrawerProps {
  open: boolean;
  onClose: () => void;
  user: AuthenticatedUser;
  displayName: string;
  threads: ConversationThread[];
  activeThreadId: string;
  colorMode: UiColorMode;
  onSelectColorMode?: (mode: UiColorMode) => void;
  onToggleColorMode: () => void;
  onSelectThread: (id: string) => void;
  onDeleteThread: (id: string) => void;
  onNewChat: () => void;
  onOpenProfile: () => void;
  onStartUpgrade: () => void;
  onOpenSettings: () => void;
  onOpenAbout: () => void;
  onLogout: () => Promise<void>;
}

export function MobileDrawer({
  open,
  onClose,
  user,
  displayName,
  threads,
  activeThreadId,
  colorMode,
  onSelectColorMode,
  onToggleColorMode,
  onSelectThread,
  onDeleteThread,
  onNewChat,
  onOpenProfile,
  onStartUpgrade,
  onOpenSettings,
  onOpenAbout,
  onLogout,
}: MobileDrawerProps) {
  const [searchQuery, setSearchQuery] = useState("");

  if (!open) return null;

  const filtered = threads.filter((t) =>
    t.title.toLowerCase().includes(searchQuery.trim().toLowerCase())
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Navigation menu"
      className="fixed inset-0 z-50 flex"
    >
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-xs"
        onClick={onClose}
      />

      <aside className="relative z-10 flex h-full w-[82vw] max-w-[320px] flex-col border-r border-zinc-200 bg-white text-zinc-900 shadow-2xl dark:border-white/10 dark:bg-[#17191e] dark:text-zinc-100">
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-zinc-200 px-4 pb-3.5 pt-[max(0.875rem,var(--jarvis-safe-top))] dark:border-white/8">
          <div className="min-w-0">
            <p className="font-display text-lg font-semibold tracking-tight text-zinc-950 dark:text-white">
              {APP_NAME}
            </p>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
              {APP_SUBTITLE}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* New Chat + Chat Search */}
        <div className="space-y-2.5 border-b border-zinc-200 p-3 dark:border-white/8">
          <button
            type="button"
            onClick={() => {
              onNewChat();
              onClose();
            }}
            className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm font-medium text-zinc-900 hover:bg-zinc-100 dark:border-white/10 dark:bg-[#22252c] dark:text-white dark:hover:bg-[#2a2e36] transition-colors"
          >
            <MessageSquarePlus className="h-4 w-4 shrink-0" />
            <span>New Chat</span>
          </button>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search chats..."
              className="min-h-[44px] w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-9 pr-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-white/10 dark:bg-[#111215] dark:text-white dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
            />
          </div>
        </div>

        {/* Chat History */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3">
          <p className="px-2 pb-2 text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Chat History
          </p>
          {filtered.length === 0 ? (
            <p className="px-2 py-3 text-xs text-zinc-400 dark:text-zinc-500">
              No conversations yet.
            </p>
          ) : (
            <div className="space-y-1">
              {filtered.map((thread) => {
                const isCurrent = thread.id === activeThreadId;
                return (
                  <div
                    key={thread.id}
                    className={`flex items-center gap-1 rounded-xl px-2 py-0.5 transition-colors ${
                      isCurrent
                        ? "bg-zinc-200/80 text-zinc-950 dark:bg-white/10 dark:text-white"
                        : "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/5"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectThread(thread.id);
                        onClose();
                      }}
                      className="flex min-h-[44px] flex-1 items-center truncate px-1 text-left text-sm"
                    >
                      <span className="truncate">{thread.title}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteThread(thread.id)}
                      aria-label={`Delete ${thread.title}`}
                      className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-zinc-400 hover:text-rose-600 dark:text-zinc-500 dark:hover:text-rose-300"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Account Profile, Theme, Settings & About */}
        <div className="space-y-1 border-t border-zinc-200 p-3 pb-[max(0.75rem,var(--jarvis-safe-bottom))] dark:border-white/8">
          {user.isAnonymous && (
            <button
              type="button"
              onClick={() => {
                onStartUpgrade();
                onClose();
              }}
              className="mb-1.5 flex min-h-[44px] w-full items-center gap-2.5 rounded-xl bg-zinc-900 px-3 py-2 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white transition-colors"
            >
              <UserPlus className="h-4 w-4 shrink-0" />
              <span>Sign Up to Save Account</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              onOpenProfile();
              onClose();
            }}
            className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-zinc-100 dark:hover:bg-white/5 transition-colors"
          >
            <UserCircle2 className="h-5 w-5 shrink-0 text-zinc-600 dark:text-zinc-300" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-zinc-950 dark:text-white truncate">
                {displayName || user.displayName}
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                {user.isAnonymous ? "Guest Mode · Temporary session" : user.email}
              </p>
            </div>
          </button>

          <div className="rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] p-1 grid grid-cols-3 gap-1 dark:border-white/10 dark:bg-[#0F172A]">
            {(
              [
                { mode: "light", label: "Light", icon: Sun },
                { mode: "dark", label: "Dark", icon: Moon },
                { mode: "system", label: "System", icon: Monitor },
              ] as const
            ).map(({ mode, label, icon: Icon }) => {
              const active = colorMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() =>
                    onSelectColorMode ? onSelectColorMode(mode) : onToggleColorMode()
                  }
                  className={`flex min-h-[34px] items-center justify-center gap-1 rounded-lg text-[11px] font-semibold transition-colors ${
                    active
                      ? "bg-white text-[var(--jarvis-accent)] shadow-xs dark:bg-[#1E293B] dark:text-[var(--jarvis-accent-text)]"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => {
              onOpenSettings();
              onClose();
            }}
            className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/5 transition-colors"
          >
            <Settings className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
            <span>Settings</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onOpenAbout();
              onClose();
            }}
            className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/5 transition-colors"
          >
            <Info className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
            <span>About</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              void onLogout();
            }}
            className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/10 transition-colors"
          >
            <LogOut className="h-4 w-4" />
            <span>Log Out</span>
          </button>

          <p className="pt-1 text-center text-[11px] text-zinc-400 dark:text-zinc-500">
            {COMPANY_ATTRIBUTION}
          </p>
        </div>
      </aside>
    </div>
  );
}

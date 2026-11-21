import {
  Info,
  LogOut,
  MessageSquarePlus,
  Search,
  Settings,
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
import type { AuthenticatedUser, ConversationThread } from "../types/jarvis";

interface MobileDrawerProps {
  open: boolean;
  onClose: () => void;
  user: AuthenticatedUser;
  displayName: string;
  threads: ConversationThread[];
  activeThreadId: string;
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
        className="fixed inset-0 bg-black/65 backdrop-blur-sm"
        onClick={onClose}
      />

      <aside className="relative z-10 flex h-full w-[82vw] max-w-[320px] flex-col bg-[#060F20] border-r border-white/10 text-slate-100 shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between px-4 pb-3.5 pt-[max(0.875rem,var(--jarvis-safe-top))] border-b border-white/8">
          <div className="min-w-0">
            <p className="font-display text-lg font-semibold tracking-tight text-white">
              {APP_NAME}
            </p>
            <p className="text-[11px] text-slate-400 truncate">
              {APP_SUBTITLE}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-400 hover:bg-white/5 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* New Chat + Chat Search */}
        <div className="p-3 space-y-2.5 border-b border-white/8">
          <button
            type="button"
            onClick={() => {
              onNewChat();
              onClose();
            }}
            className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl bg-sky-500/15 border border-sky-400/25 px-3.5 py-2.5 text-sm font-medium text-sky-200 hover:bg-sky-500/25 transition-colors"
          >
            <MessageSquarePlus className="h-4 w-4 shrink-0" />
            <span>New Chat</span>
          </button>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search chats..."
              className="min-h-[44px] w-full rounded-xl border border-white/10 bg-[#040A16] pl-9 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-sky-400/50 focus:outline-none"
            />
          </div>
        </div>

        {/* Chat History */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3">
          <p className="px-2 pb-2 text-xs font-medium text-slate-400">
            Chat History
          </p>
          {filtered.length === 0 ? (
            <p className="px-2 py-3 text-xs text-slate-500">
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
                        ? "bg-sky-500/15 text-white"
                        : "text-slate-300 hover:bg-white/5"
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
                      className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-slate-500 hover:text-rose-300"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Account Profile, Guest Upgrade, Settings & About */}
        <div className="border-t border-white/8 p-3 space-y-1 pb-[max(0.75rem,var(--jarvis-safe-bottom))]">
          {user.isAnonymous && (
            <button
              type="button"
              onClick={() => {
                onStartUpgrade();
                onClose();
              }}
              className="mb-1.5 flex min-h-[44px] w-full items-center gap-2.5 rounded-xl bg-sky-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors"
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
            className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-white/5 transition-colors"
          >
            <UserCircle2 className="h-5 w-5 shrink-0 text-sky-300" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-white truncate">
                {displayName || user.displayName}
              </p>
              <p className="text-[11px] text-slate-400 truncate">
                {user.isAnonymous ? "Guest Mode · Temporary session" : user.email}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onOpenSettings();
              onClose();
            }}
            className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-slate-200 hover:bg-white/5 transition-colors"
          >
            <Settings className="h-4 w-4 text-slate-400" />
            <span>Settings</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onOpenAbout();
              onClose();
            }}
            className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-slate-200 hover:bg-white/5 transition-colors"
          >
            <Info className="h-4 w-4 text-slate-400" />
            <span>About</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              void onLogout();
            }}
            className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-rose-200 hover:bg-rose-500/10 transition-colors"
          >
            <LogOut className="h-4 w-4 text-rose-300" />
            <span>Log Out</span>
          </button>

          <p className="pt-1 text-center text-[11px] text-slate-500">
            {COMPANY_ATTRIBUTION}
          </p>
        </div>
      </aside>
    </div>
  );
}

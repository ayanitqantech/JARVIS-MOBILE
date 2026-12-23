import {
  Check,
  ChevronsUpDown,
  Info,
  LogOut,
  Monitor,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Search,
  Settings,
  SquarePen,
  Sun,
  Trash2,
  UserCircle2,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { APP_NAME } from "../constants/jarvisDefaults";
import type { UiColorMode } from "../services/localAccountStore";
import type { AuthenticatedUser, ConversationThread } from "../types/jarvis";
import {
  filterThreadsByQuery,
  groupThreadsByDate,
} from "../utils/threadGrouping";

interface MobileDrawerProps {
  /** Mobile slide-over drawer open state (< md) */
  open: boolean;
  onClose: () => void;
  /** Desktop/tablet collapsible sidebar open state (>= md) */
  desktopOpen?: boolean;
  onToggleDesktop?: () => void;
  /** Force mobile overlay mode (e.g., on native Capacitor phone builds) */
  forceOverlay?: boolean;
  user: AuthenticatedUser;
  displayName: string;
  threads: ConversationThread[];
  activeThreadId: string;
  colorMode: UiColorMode;
  onSelectColorMode?: (mode: UiColorMode) => void;
  onToggleColorMode: () => void;
  onSelectThread: (id: string) => void;
  onRenameThread?: (id: string, nextTitle: string) => Promise<void> | void;
  onDeleteThread: (id: string) => void;
  onNewChat: () => void;
  onOpenProfile: () => void;
  onStartUpgrade: () => void;
  onOpenSettings: () => void;
  onOpenAbout: () => void;
  onLogout: () => Promise<void>;
}

function getInitials(name: string, email: string): string {
  const source = (name || email || "J").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function MobileDrawer({
  open,
  onClose,
  desktopOpen = true,
  onToggleDesktop,
  forceOverlay = false,
  user,
  displayName,
  threads,
  activeThreadId,
  colorMode,
  onSelectColorMode,
  onToggleColorMode,
  onSelectThread,
  onRenameThread,
  onDeleteThread,
  onNewChat,
  onOpenProfile,
  onStartUpgrade,
  onOpenSettings,
  onOpenAbout,
  onLogout,
}: MobileDrawerProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [activeMenuThreadId, setActiveMenuThreadId] = useState<string | null>(
    null
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const accountMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const threadMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const cancelEditRef = useRef(false);

  const resolvedName = displayName || user.displayName || "User";
  const accountSubLabel = user.isAnonymous
    ? "Guest session"
    : user.email || "Signed in";
  const initials = getInitials(resolvedName, user.email);

  const groupedThreads = useMemo(() => {
    const filtered = filterThreadsByQuery(threads, searchQuery);
    return groupThreadsByDate(filtered);
  }, [threads, searchQuery]);

  // Prevent background scrolling while mobile slide-over drawer is open
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  // Focus search input when expanded
  useEffect(() => {
    if (searchOpen) {
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [searchOpen]);

  // Focus rename input when editing starts
  useEffect(() => {
    if (editingThreadId) {
      window.requestAnimationFrame(() => {
        editInputRef.current?.focus();
        editInputRef.current?.select();
      });
    }
  }, [editingThreadId]);

  // Close menus on outside click
  useEffect(() => {
    if (!accountMenuOpen && !activeMenuThreadId) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        accountMenuOpen &&
        accountMenuContainerRef.current &&
        !accountMenuContainerRef.current.contains(target)
      ) {
        setAccountMenuOpen(false);
      }
      if (
        activeMenuThreadId &&
        threadMenuContainerRef.current &&
        !threadMenuContainerRef.current.contains(target)
      ) {
        setActiveMenuThreadId(null);
        setConfirmDeleteId(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
    };
  }, [accountMenuOpen, activeMenuThreadId]);

  // Escape key dismisses popovers, rename, search, or mobile drawer
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (accountMenuOpen) {
        e.stopPropagation();
        setAccountMenuOpen(false);
      } else if (activeMenuThreadId) {
        e.stopPropagation();
        setActiveMenuThreadId(null);
        setConfirmDeleteId(null);
      } else if (editingThreadId) {
        e.stopPropagation();
        setEditingThreadId(null);
        setEditingTitle("");
      } else if (open) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [accountMenuOpen, activeMenuThreadId, editingThreadId, open, onClose]);

  const commitRename = async (threadId: string) => {
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      return;
    }
    const trimmed = editingTitle.trim();
    setEditingThreadId(null);
    setEditingTitle("");
    if (!trimmed || !onRenameThread) return;
    const existing = threads.find((t) => t.id === threadId);
    if (existing && existing.title === trimmed) return;
    await onRenameThread(threadId, trimmed);
  };

  const renderSidebarBody = (isOverlay: boolean) => {
    const handleCloseIfOverlay = () => {
      if (isOverlay) {
        onClose();
      }
      setAccountMenuOpen(false);
      setActiveMenuThreadId(null);
      setConfirmDeleteId(null);
    };

    return (
      <div className="flex h-full w-full flex-col bg-[#F9FAFB] text-zinc-900 dark:bg-[#111318] dark:text-zinc-100">
        {/* Top Section: Brand, Collapse/Close, New Chat, Search Chats */}
        <div className="shrink-0 px-2.5 pb-2 pt-[max(0.625rem,var(--jarvis-safe-top))]">
          <div className="flex items-center justify-between gap-2 pl-2 pr-0.5">
            <button
              type="button"
              onClick={() => {
                onNewChat();
                handleCloseIfOverlay();
              }}
              className="flex min-h-[44px] min-w-0 items-center gap-2.5 rounded-xl pr-2 text-left transition-colors hover:bg-zinc-200/60 dark:hover:bg-white/6"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--jarvis-accent)] font-display text-xs font-bold text-white">
                J
              </span>
              <span className="font-display text-[15px] font-semibold tracking-tight text-zinc-950 dark:text-white truncate">
                {APP_NAME}
              </span>
            </button>

            <button
              type="button"
              onClick={isOverlay ? onClose : onToggleDesktop}
              aria-label={isOverlay ? "Close sidebar" : "Collapse sidebar"}
              title={isOverlay ? "Close sidebar" : "Collapse sidebar"}
              className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-zinc-500 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/8 dark:hover:text-white"
            >
              {isOverlay ? (
                <X className="h-5 w-5" />
              ) : (
                <PanelLeftClose className="h-5 w-5" />
              )}
            </button>
          </div>

          <div className="mt-1 space-y-0.5">
            <button
              type="button"
              onClick={() => {
                onNewChat();
                handleCloseIfOverlay();
              }}
              className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-2.5 text-sm font-medium text-zinc-800 transition-colors hover:bg-zinc-200/70 dark:text-zinc-100 dark:hover:bg-white/8"
            >
              <SquarePen className="h-4 w-4 shrink-0 text-zinc-600 dark:text-zinc-300" />
              <span>New chat</span>
            </button>

            {searchOpen ? (
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 h-4 w-4 text-zinc-400" />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setSearchQuery("");
                      setSearchOpen(false);
                    }
                  }}
                  placeholder="Search chats..."
                  aria-label="Search chats"
                  className="min-h-[44px] w-full rounded-xl border border-zinc-200 bg-white pl-9 pr-9 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#191c24] dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setSearchOpen(false);
                  }}
                  aria-label="Clear search"
                  className="absolute right-1 flex h-9 w-9 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/10 dark:hover:text-zinc-200"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-2.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-200/70 hover:text-zinc-950 dark:text-zinc-300 dark:hover:bg-white/8 dark:hover:text-white"
              >
                <Search className="h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-400" />
                <span>Search chats</span>
              </button>
            )}
          </div>
        </div>

        {/* Middle Section: Date-Grouped Conversation History */}
        <nav
          aria-label="Chat history"
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2.5 py-2 space-y-4"
        >
          {groupedThreads.length === 0 ? (
            <div className="px-2.5 py-6 text-center">
              <p className="text-xs text-zinc-400 dark:text-zinc-500">
                {searchQuery.trim()
                  ? "No chats match your search."
                  : "Your conversations will appear here."}
              </p>
            </div>
          ) : (
            groupedThreads.map((group) => (
              <section key={group.label} className="space-y-0.5">
                <h2 className="px-2.5 pb-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  {group.label}
                </h2>
                {group.threads.map((thread) => {
                  const isCurrent = thread.id === activeThreadId;
                  const isEditing = editingThreadId === thread.id;
                  const isMenuOpen = activeMenuThreadId === thread.id;
                  const isConfirmingDelete = confirmDeleteId === thread.id;

                  if (isEditing) {
                    return (
                      <form
                        key={thread.id}
                        onSubmit={(e) => {
                          e.preventDefault();
                          void commitRename(thread.id);
                        }}
                        className="flex items-center gap-1 rounded-xl bg-white px-2 py-1 ring-1 ring-[var(--jarvis-accent)] dark:bg-[#191c24]"
                      >
                        <input
                          ref={editInputRef}
                          type="text"
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.stopPropagation();
                              cancelEditRef.current = true;
                              setEditingThreadId(null);
                              setEditingTitle("");
                            }
                          }}
                          onBlur={() => {
                            void commitRename(thread.id);
                          }}
                          aria-label="Rename conversation"
                          className="min-h-[36px] min-w-0 flex-1 bg-transparent px-1 text-sm text-zinc-900 focus:outline-none dark:text-white"
                        />
                        <button
                          type="submit"
                          onMouseDown={(e) => e.preventDefault()}
                          aria-label="Save conversation title"
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--jarvis-accent)] hover:bg-indigo-50 dark:hover:bg-white/10"
                        >
                          <Check className="h-4 w-4" />
                        </button>
                      </form>
                    );
                  }

                  return (
                    <div
                      key={thread.id}
                      ref={isMenuOpen ? threadMenuContainerRef : undefined}
                      className={`group relative flex items-center rounded-xl transition-colors ${
                        isCurrent
                          ? "bg-zinc-200/80 text-zinc-950 dark:bg-white/12 dark:text-white"
                          : "text-zinc-700 hover:bg-zinc-200/50 dark:text-zinc-300 dark:hover:bg-white/6"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectThread(thread.id);
                          handleCloseIfOverlay();
                        }}
                        className="flex min-h-[44px] min-w-0 flex-1 items-center px-2.5 text-left text-[13.5px] leading-snug"
                      >
                        <span
                          className={`truncate ${isCurrent ? "font-medium" : "font-normal"}`}
                        >
                          {thread.title}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isMenuOpen) {
                            setActiveMenuThreadId(null);
                            setConfirmDeleteId(null);
                          } else {
                            setAccountMenuOpen(false);
                            setActiveMenuThreadId(thread.id);
                            setConfirmDeleteId(null);
                          }
                        }}
                        aria-label={`Options for ${thread.title}`}
                        aria-expanded={isMenuOpen}
                        aria-haspopup="menu"
                        className={`mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-opacity hover:bg-zinc-300/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/12 dark:hover:text-white ${
                          isCurrent || isMenuOpen || isOverlay
                            ? "opacity-100"
                            : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                        }`}
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>

                      {isMenuOpen && (
                        <div
                          role="menu"
                          className="absolute right-1 top-full z-40 mt-1 w-44 rounded-2xl border border-zinc-200 bg-white p-1.5 shadow-lg dark:border-white/12 dark:bg-[#1e2129]"
                        >
                          {isConfirmingDelete ? (
                            <div className="space-y-1 p-1">
                              <p className="px-1.5 pb-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                                Delete this chat?
                              </p>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setActiveMenuThreadId(null);
                                  setConfirmDeleteId(null);
                                  onDeleteThread(thread.id);
                                }}
                                className="flex min-h-[38px] w-full items-center gap-2 rounded-xl bg-rose-600 px-2.5 text-xs font-semibold text-white hover:bg-rose-700"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>Delete</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => setConfirmDeleteId(null)}
                                className="flex min-h-[36px] w-full items-center justify-center rounded-xl text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/8"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <>
                              {onRenameThread && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setActiveMenuThreadId(null);
                                    setEditingThreadId(thread.id);
                                    setEditingTitle(thread.title);
                                  }}
                                  className="flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-2.5 text-[13px] font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/8"
                                >
                                  <Pencil className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400" />
                                  <span>Rename</span>
                                </button>
                              )}
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => setConfirmDeleteId(thread.id)}
                                className="flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-2.5 text-[13px] font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/12"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>Delete</span>
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            ))
          )}
        </nav>

        {/* Bottom Section: Compact Account Entry + Popover Account Menu */}
        <div
          ref={accountMenuContainerRef}
          className="relative shrink-0 border-t border-zinc-200/80 px-2.5 pt-2 pb-[max(0.625rem,var(--jarvis-safe-bottom))] dark:border-white/8"
        >
          {accountMenuOpen && (
            <div
              role="menu"
              aria-label="Account menu"
              className="absolute bottom-[calc(100%+0.375rem)] left-2.5 right-2.5 z-50 rounded-2xl border border-zinc-200 bg-white p-1.5 shadow-xl dark:border-white/12 dark:bg-[#1b1e26]"
            >
              {/* Account Information */}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  onOpenProfile();
                  handleCloseIfOverlay();
                }}
                className="flex min-h-[48px] w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-zinc-100 dark:hover:bg-white/6"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--jarvis-accent)]/12 text-xs font-semibold text-[var(--jarvis-accent)] dark:bg-[var(--jarvis-accent)]/25 dark:text-[var(--jarvis-accent-text)]">
                  {initials}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold text-zinc-950 dark:text-white">
                    {resolvedName}
                  </p>
                  <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                    {accountSubLabel}
                  </p>
                </div>
                <UserCircle2 className="h-4 w-4 shrink-0 text-zinc-400" />
              </button>

              {user.isAnonymous && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    onStartUpgrade();
                    handleCloseIfOverlay();
                  }}
                  className="mt-1 flex min-h-[40px] w-full items-center gap-2.5 rounded-xl bg-[var(--jarvis-accent)] px-2.5 text-[13px] font-medium text-white transition-colors hover:bg-[var(--jarvis-accent-hover)]"
                >
                  <UserPlus className="h-4 w-4 shrink-0" />
                  <span>Sign up to save chats</span>
                </button>
              )}

              <div className="my-1.5 h-px bg-zinc-200/80 dark:bg-white/8" />

              {/* Settings */}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  onOpenSettings();
                  handleCloseIfOverlay();
                }}
                className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-2.5 text-[13px] font-medium text-zinc-800 transition-colors hover:bg-zinc-100 dark:text-zinc-100 dark:hover:bg-white/8"
              >
                <Settings className="h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-400" />
                <span>Settings</span>
              </button>

              {/* Personalization / Theme */}
              <div className="px-2.5 py-1.5">
                <p className="mb-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Theme
                </p>
                <div className="grid grid-cols-3 gap-1 rounded-xl bg-zinc-100 p-0.5 dark:bg-[#111318]">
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
                        role="menuitemradio"
                        aria-checked={active}
                        onClick={() =>
                          onSelectColorMode
                            ? onSelectColorMode(mode)
                            : onToggleColorMode()
                        }
                        className={`flex min-h-[34px] items-center justify-center gap-1 rounded-lg text-[11px] font-medium transition-colors ${
                          active
                            ? "bg-white text-zinc-950 shadow-xs dark:bg-[#242833] dark:text-white"
                            : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* About JARVIS */}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  onOpenAbout();
                  handleCloseIfOverlay();
                }}
                className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-2.5 text-[13px] font-medium text-zinc-800 transition-colors hover:bg-zinc-100 dark:text-zinc-100 dark:hover:bg-white/8"
              >
                <Info className="h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-400" />
                <span>About {APP_NAME}</span>
              </button>

              <div className="my-1.5 h-px bg-zinc-200/80 dark:bg-white/8" />

              {/* Log Out */}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  handleCloseIfOverlay();
                  void onLogout();
                }}
                className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-2.5 text-[13px] font-medium text-rose-600 transition-colors hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/12"
              >
                <LogOut className="h-4 w-4 shrink-0" />
                <span>Log out</span>
              </button>
            </div>
          )}

          {/* Compact Profile Trigger */}
          <button
            type="button"
            onClick={() => {
              setActiveMenuThreadId(null);
              setAccountMenuOpen((prev) => !prev);
            }}
            aria-expanded={accountMenuOpen}
            aria-haspopup="menu"
            aria-label="Open account menu"
            className={`flex min-h-[48px] w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition-colors ${
              accountMenuOpen
                ? "bg-zinc-200/80 dark:bg-white/10"
                : "hover:bg-zinc-200/60 dark:hover:bg-white/6"
            }`}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--jarvis-accent)] text-xs font-semibold text-white">
              {initials}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-zinc-950 dark:text-white">
                {resolvedName}
              </p>
              <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                {accountSubLabel}
              </p>
            </div>
            <ChevronsUpDown className="h-4 w-4 shrink-0 text-zinc-400" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop / Tablet collapsible inline sidebar (>= md) */}
      {!forceOverlay && (
        <aside
          aria-label="Navigation sidebar"
          aria-hidden={!desktopOpen}
          className={`hidden md:flex h-full shrink-0 overflow-hidden border-r border-zinc-200 transition-[width] duration-200 ease-out dark:border-white/8 ${
            desktopOpen ? "w-[268px]" : "w-0 border-r-0"
          }`}
        >
          <div className="h-full w-[268px] shrink-0">
            {renderSidebarBody(false)}
          </div>
        </aside>
      )}

      {/* Mobile (and native phone) slide-over overlay drawer */}
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
          className={`fixed inset-0 z-50 flex ${forceOverlay ? "" : "md:hidden"}`}
        >
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-[1px] transition-opacity"
            onClick={onClose}
          />
          <aside className="relative z-10 flex h-full w-[min(300px,86vw)] flex-col border-r border-zinc-200 shadow-2xl dark:border-white/10">
            {renderSidebarBody(true)}
          </aside>
        </div>
      )}
    </>
  );
}

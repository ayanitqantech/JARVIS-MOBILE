/**
 * Shared Tailwind design tokens derived from ChatWorkspace.tsx so every
 * active Settings panel shares one consistent light/dark zinc visual system.
 */
export const UI_CARD =
  "rounded-2xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-[#171a22]";

export const UI_CARD_COMPACT =
  "rounded-2xl border border-zinc-200 bg-white p-3.5 dark:border-white/10 dark:bg-[#171a22]";

export const UI_INSET =
  "rounded-xl border border-zinc-200 bg-zinc-50 dark:border-white/8 dark:bg-[#0F1115]";

export const UI_DIALOG =
  "rounded-3xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-white/12 dark:bg-[#171a22]";

export const UI_INPUT =
  "min-h-[44px] w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#0F1115] dark:text-zinc-100 dark:placeholder:text-zinc-500";

export const UI_INPUT_SM =
  "min-h-[40px] w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#0F1115] dark:text-zinc-100 dark:placeholder:text-zinc-500";

export const UI_SELECT =
  "min-h-[44px] w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-900 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#0F1115] dark:text-zinc-100";

export const UI_SELECT_SM =
  "min-h-[40px] w-full rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 text-xs text-zinc-900 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#0F1115] dark:text-zinc-100";

export const UI_TEXTAREA =
  "w-full rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#0F1115] dark:text-zinc-100 dark:placeholder:text-zinc-500";

export const UI_LABEL =
  "block text-xs font-medium text-zinc-700 dark:text-zinc-300";

export const UI_BTN_PRIMARY =
  "inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-[var(--jarvis-accent)] px-4 text-xs font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-50 transition-colors";

export const UI_BTN_SECONDARY =
  "inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-100 px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-200/80 disabled:opacity-50 dark:border-white/12 dark:bg-white/6 dark:text-zinc-200 dark:hover:bg-white/12 transition-colors";

export const UI_BTN_ACCENT_SOFT =
  "inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-[var(--jarvis-accent)]/25 bg-[var(--jarvis-accent-soft)] px-3 text-xs font-medium text-[var(--jarvis-accent-text)] hover:opacity-90 disabled:opacity-45 transition-opacity";

export const UI_BTN_DANGER_SOFT =
  "inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-400/25 dark:bg-rose-500/10 dark:text-rose-200 dark:hover:bg-rose-500/20 transition-colors";

export const UI_ALERT_OK =
  "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200";

export const UI_ALERT_ERR =
  "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200";

export const UI_ALERT_WARN =
  "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200";

export const UI_SEGMENT_TRACK =
  "rounded-2xl border border-zinc-200 bg-zinc-100 p-1 dark:border-white/10 dark:bg-[#171a22]";

export const UI_SEGMENT_ACTIVE =
  "bg-white text-[var(--jarvis-accent)] shadow-xs dark:bg-[#232734] dark:text-[var(--jarvis-accent-text)]";

export const UI_SEGMENT_INACTIVE =
  "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200";

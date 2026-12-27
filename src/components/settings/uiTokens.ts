/**
 * Shared Tailwind design tokens for settings panels and reusable containers.
 */

export const UI_CARD =
  "rounded-2xl border border-zinc-200/80 bg-white p-4 shadow-xs dark:border-white/10 dark:bg-[#171A21]";

export const UI_CARD_COMPACT =
  "rounded-xl border border-zinc-200/80 bg-white p-3.5 shadow-xs dark:border-white/10 dark:bg-[#171A21]";

export const UI_INSET =
  "rounded-xl border border-zinc-200/80 bg-zinc-50/80 dark:border-white/10 dark:bg-white/[0.03]";

export const UI_DIALOG =
  "rounded-2xl border border-zinc-200 bg-white p-5 shadow-xl dark:border-white/10 dark:bg-[#171A21]";

export const UI_LABEL =
  "block text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400";

export const UI_INPUT =
  "w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--jarvis-accent)]/20 disabled:cursor-not-allowed disabled:opacity-60 dark:border-white/10 dark:bg-[#0F1115] dark:text-white dark:placeholder:text-zinc-500";

export const UI_INPUT_SM =
  "w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--jarvis-accent)]/20 disabled:cursor-not-allowed disabled:opacity-60 dark:border-white/10 dark:bg-[#0F1115] dark:text-white dark:placeholder:text-zinc-500";

export const UI_SELECT =
  "w-full rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-sm text-zinc-900 focus:border-[var(--jarvis-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--jarvis-accent)]/20 disabled:cursor-not-allowed disabled:opacity-60 dark:border-white/10 dark:bg-[#0F1115] dark:text-white";

export const UI_SELECT_SM =
  "w-full rounded-xl border border-zinc-200 bg-white px-2.5 py-2 text-xs text-zinc-900 focus:border-[var(--jarvis-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--jarvis-accent)]/20 disabled:cursor-not-allowed disabled:opacity-60 dark:border-white/10 dark:bg-[#0F1115] dark:text-white";

export const UI_TEXTAREA =
  "w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--jarvis-accent)]/20 disabled:cursor-not-allowed disabled:opacity-60 dark:border-white/10 dark:bg-[#0F1115] dark:text-white dark:placeholder:text-zinc-500";

export const UI_BTN_PRIMARY =
  "inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-[var(--jarvis-accent)] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[var(--jarvis-accent-hover)] disabled:cursor-not-allowed disabled:opacity-50";

export const UI_BTN_SECONDARY =
  "inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-200 dark:hover:bg-white/[0.08]";

export const UI_BTN_ACCENT_SOFT =
  "inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-[var(--jarvis-accent)]/25 bg-[var(--jarvis-accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--jarvis-accent-text)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";

export const UI_BTN_DANGER_SOFT =
  "inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20";

export const UI_ALERT_OK =
  "border-emerald-200 bg-emerald-50/80 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200";

export const UI_ALERT_WARN =
  "border-amber-200 bg-amber-50/80 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200";

export const UI_ALERT_ERR =
  "border-rose-200 bg-rose-50/80 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200";

export const UI_SEGMENT_TRACK =
  "rounded-xl border border-zinc-200/80 bg-zinc-100/90 p-1 dark:border-white/10 dark:bg-white/[0.04]";

export const UI_SEGMENT_ACTIVE =
  "rounded-lg bg-white text-zinc-900 shadow-xs dark:bg-[#171A21] dark:text-white";

export const UI_SEGMENT_INACTIVE =
  "rounded-lg text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white";

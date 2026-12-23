import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  KeyRound,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { useMemo } from "react";
import {
  getManagedPublicStatus,
  getPersonalUsageSnapshot,
} from "../../services/managed/managedUsageService";
import type { AiExecutionMode } from "../../types/jarvis";

interface ManagedAiStatusPanelProps {
  uid: string;
  activeMode: AiExecutionMode;
  onSelectMode: (mode: AiExecutionMode) => void;
}

function formatPercentUsed(used: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

export function ManagedAiStatusPanel({
  uid,
  activeMode,
  onSelectMode,
}: ManagedAiStatusPanelProps) {
  const status = useMemo(() => getManagedPublicStatus(uid), [uid]);
  const personalUsage = useMemo(() => getPersonalUsageSnapshot(uid), [uid]);

  const requestsPct = formatPercentUsed(
    status.usage.totalRequests,
    status.limits.dailyRequests
  );
  const charsPct = formatPercentUsed(
    status.usage.totalChars,
    status.limits.dailyTotalChars
  );

  const isManagedActive = activeMode === "managed";

  const statusTone =
    status.status === "ready"
      ? {
          icon: CheckCircle2,
          iconClass: "text-emerald-600 dark:text-emerald-400",
          label: "Ready",
          borderClass: "border-emerald-200 dark:border-emerald-500/30",
          bgClass: "bg-emerald-50/70 dark:bg-emerald-500/10",
        }
      : status.status === "cooldown"
        ? {
            icon: Clock,
            iconClass: "text-amber-600 dark:text-amber-400",
            label: "Cooldown",
            borderClass: "border-amber-200 dark:border-amber-500/30",
            bgClass: "bg-amber-50/70 dark:bg-amber-500/10",
          }
        : status.status === "limit_reached"
          ? {
              icon: AlertTriangle,
              iconClass: "text-rose-600 dark:text-rose-400",
              label: "Daily Limit Reached",
              borderClass: "border-rose-200 dark:border-rose-500/30",
              bgClass: "bg-rose-50/70 dark:bg-rose-500/10",
            }
          : {
              icon: ShieldAlert,
              iconClass: "text-amber-600 dark:text-amber-400",
              label: "Not Configured",
              borderClass: "border-amber-200 dark:border-amber-500/30",
              bgClass: "bg-amber-50/70 dark:bg-amber-500/10",
            };

  const StatusIcon = statusTone.icon;

  return (
    <div className="space-y-4">
      {/* Status Banner */}
      <div
        className={`rounded-2xl border p-4 space-y-3 ${statusTone.borderClass} ${statusTone.bgClass}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-[var(--jarvis-accent)] shadow-xs dark:bg-[#0F172A]">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  JARVIS Managed AI
                </h3>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  <StatusIcon className={`h-3.5 w-3.5 ${statusTone.iconClass}`} />
                  {statusTone.label}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {status.statusMessage}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          {isManagedActive ? (
            <div className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--jarvis-accent)] px-4 text-xs font-semibold text-white">
              <CheckCircle2 className="h-4 w-4" />
              <span>Active AI Mode</span>
            </div>
          ) : (
            <button
              type="button"
              disabled={!status.available}
              onClick={() => onSelectMode("managed")}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--jarvis-accent)] px-4 text-xs font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-45 transition-colors"
            >
              <Sparkles className="h-4 w-4" />
              <span>Use JARVIS AI</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onSelectMode("personal")}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[#E5E7EB] bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:bg-[#0F172A] dark:text-slate-200 dark:hover:bg-white/5 transition-colors"
          >
            <KeyRound className="h-4 w-4" />
            <span>{isManagedActive ? "Switch to Personal AI" : "Open Personal AI"}</span>
          </button>
        </div>
      </div>

      {/* Daily Usage Bars */}
      <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-4 dark:border-white/10 dark:bg-[#1E293B]">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
            Daily Allowance
          </h4>
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Resets at midnight local time
          </span>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-600 dark:text-slate-300">
              Requests Used
            </span>
            <span className="font-mono font-medium tabular-nums text-slate-900 dark:text-white">
              {status.usage.totalRequests} / {status.limits.dailyRequests}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
            <div
              className="h-full rounded-full bg-[var(--jarvis-accent)] transition-all"
              style={{ width: `${requestsPct}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {status.remainingDailyRequests} remaining today
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-600 dark:text-slate-300">
              Characters Used
            </span>
            <span className="font-mono font-medium tabular-nums text-slate-900 dark:text-white">
              {status.usage.totalChars.toLocaleString()} /{" "}
              {status.limits.dailyTotalChars.toLocaleString()}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
            <div
              className="h-full rounded-full bg-[var(--jarvis-accent)] transition-all"
              style={{ width: `${charsPct}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {status.remainingDailyChars.toLocaleString()} characters remaining today
          </p>
        </div>

        <div className="divide-y divide-[#E5E7EB] border-t border-[#E5E7EB] pt-1 text-xs dark:divide-white/10 dark:border-white/10">
          <div className="flex items-center justify-between py-2">
            <span className="text-slate-500 dark:text-slate-400">
              Per-conversation limit
            </span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-white">
              {status.limits.perChatRequests} requests
            </span>
          </div>
          <div className="flex items-center justify-between py-2">
            <span className="text-slate-500 dark:text-slate-400">
              Max input per request
            </span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-white">
              {status.limits.maxInputChars.toLocaleString()} chars
            </span>
          </div>
          <div className="flex items-center justify-between py-2">
            <span className="text-slate-500 dark:text-slate-400">
              Max output per response
            </span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-white">
              {status.limits.maxOutputChars.toLocaleString()} chars
            </span>
          </div>
          <div className="flex items-center justify-between py-2">
            <span className="text-slate-500 dark:text-slate-400">
              Request cooldown
            </span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-white">
              {status.limits.cooldownMs > 0
                ? `${(status.limits.cooldownMs / 1000).toFixed(1)}s`
                : "None"}
            </span>
          </div>
        </div>
      </div>

      {/* Separate Personal AI Tracking Summary */}
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#E5E7EB] bg-white px-4 py-3 text-xs dark:border-white/10 dark:bg-[#1E293B]">
        <div className="min-w-0">
          <p className="font-semibold text-slate-900 dark:text-white">
            Personal AI (BYOK) Today
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Tracked separately — does not count toward JARVIS AI limits
          </p>
        </div>
        <span className="shrink-0 font-mono font-medium tabular-nums text-slate-700 dark:text-slate-200">
          {personalUsage.totalRequests} req
        </span>
      </div>

      {/* Honest Security & Enforcement Note */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-[#E5E7EB] bg-[#F8FAFC] p-3.5 text-xs leading-relaxed text-slate-600 dark:border-white/10 dark:bg-[#1E293B]/60 dark:text-slate-300">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
        <div className="space-y-1">
          <p>
            JARVIS Managed AI automatically routes your task across app-managed services without requiring your own API keys.
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {status.note} When backed by the JARVIS remote Worker, upstream provider credentials remain strictly server-side and are never stored on your device. Built-in device usage limits remain best-effort allowances.
          </p>
        </div>
      </div>
    </div>
  );
}

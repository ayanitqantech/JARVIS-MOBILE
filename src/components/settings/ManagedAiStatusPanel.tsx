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
import { AdPlacementContainer } from "../ads/AdPlacementContainer";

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
  const monthlyRequestsLimit = status.limits.monthlyRequests ?? 0;
  const monthlyRequestsUsed = status.usage.monthlyRequests ?? status.usage.totalRequests;
  const monthlyRequestsRemaining =
    status.remainingMonthlyRequests ?? Math.max(0, monthlyRequestsLimit - monthlyRequestsUsed);
  const monthlyRequestsPct = formatPercentUsed(monthlyRequestsUsed, monthlyRequestsLimit);

  const monthlyCharsLimit = status.limits.monthlyTotalChars ?? 0;
  const monthlyCharsUsed = status.usage.monthlyChars ?? status.usage.totalChars;
  const monthlyCharsRemaining =
    status.remainingMonthlyChars ?? Math.max(0, monthlyCharsLimit - monthlyCharsUsed);
  const monthlyCharsPct = formatPercentUsed(monthlyCharsUsed, monthlyCharsLimit);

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
        : status.status === "maintenance"
          ? {
              icon: AlertTriangle,
              iconClass: "text-amber-600 dark:text-amber-400",
              label: "Maintenance",
              borderClass: "border-amber-200 dark:border-amber-500/30",
              bgClass: "bg-amber-50/70 dark:bg-amber-500/10",
            }
          : status.status === "limit_reached"
            ? {
                icon: AlertTriangle,
                iconClass: "text-rose-600 dark:text-rose-400",
                label: "Limit Reached",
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
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-[var(--jarvis-accent)] shadow-xs dark:bg-[#0F1115]">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
                  JARVIS Managed AI
                </h3>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                  <StatusIcon className={`h-3.5 w-3.5 ${statusTone.iconClass}`} />
                  {statusTone.label}
                </span>
                {status.isAdminTier && (
                  <span className="text-[11px] font-semibold text-[var(--jarvis-accent)] dark:text-[var(--jarvis-accent-text)]">
                    · Admin Tier
                  </span>
                )}
              </div>
              <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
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
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 dark:border-white/12 dark:bg-[#0F1115] dark:text-zinc-200 dark:hover:bg-white/6 transition-colors"
          >
            <KeyRound className="h-4 w-4" />
            <span>{isManagedActive ? "Switch to Personal AI" : "Open Personal AI"}</span>
          </button>
        </div>
      </div>

      {/* Daily & Monthly Allowance */}
      <div className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-4 dark:border-white/10 dark:bg-[#171a22]">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-zinc-900 dark:text-white">
            {status.isAdminTier ? "Admin Allowance" : "Daily Allowance"}
          </h4>
          <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            Resets at midnight local time
          </span>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-zinc-600 dark:text-zinc-300">
              Requests Used
            </span>
            <span className="font-mono font-medium tabular-nums text-zinc-900 dark:text-white">
              {status.usage.totalRequests} / {status.limits.dailyRequests}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-white/10">
            <div
              className="h-full rounded-full bg-[var(--jarvis-accent)] transition-all"
              style={{ width: `${requestsPct}%` }}
            />
          </div>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {status.remainingDailyRequests} remaining today
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-zinc-600 dark:text-zinc-300">
              Characters Used
            </span>
            <span className="font-mono font-medium tabular-nums text-zinc-900 dark:text-white">
              {status.usage.totalChars.toLocaleString()} /{" "}
              {status.limits.dailyTotalChars.toLocaleString()}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-white/10">
            <div
              className="h-full rounded-full bg-[var(--jarvis-accent)] transition-all"
              style={{ width: `${charsPct}%` }}
            />
          </div>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {status.remainingDailyChars.toLocaleString()} characters remaining today
          </p>
        </div>

        {monthlyRequestsLimit > 0 && (
          <div className="space-y-1.5 border-t border-zinc-200 pt-3 dark:border-white/8">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-600 dark:text-zinc-300">
                Monthly Requests
              </span>
              <span className="font-mono font-medium tabular-nums text-zinc-900 dark:text-white">
                {monthlyRequestsUsed.toLocaleString()} / {monthlyRequestsLimit.toLocaleString()}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-white/10">
              <div
                className="h-full rounded-full bg-[var(--jarvis-accent)] transition-all"
                style={{ width: `${monthlyRequestsPct}%` }}
              />
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {monthlyRequestsRemaining.toLocaleString()} remaining this month
              {monthlyCharsLimit > 0
                ? ` · ${monthlyCharsRemaining.toLocaleString()} chars left (${monthlyCharsPct}% used)`
                : ""}
            </p>
          </div>
        )}

        <div className="divide-y divide-zinc-200 border-t border-zinc-200 pt-1 text-xs dark:divide-white/8 dark:border-white/8">
          <div className="flex items-center justify-between py-2">
            <span className="text-zinc-500 dark:text-zinc-400">
              Per-conversation limit
            </span>
            <span className="font-mono tabular-nums text-zinc-900 dark:text-white">
              {status.limits.perChatRequests} requests
            </span>
          </div>
          <div className="flex items-center justify-between py-2">
            <span className="text-zinc-500 dark:text-zinc-400">
              Max input per request
            </span>
            <span className="font-mono tabular-nums text-zinc-900 dark:text-white">
              {status.limits.maxInputChars.toLocaleString()} chars
            </span>
          </div>
          <div className="flex items-center justify-between py-2">
            <span className="text-zinc-500 dark:text-zinc-400">
              Max output per response
            </span>
            <span className="font-mono tabular-nums text-zinc-900 dark:text-white">
              {status.limits.maxOutputChars.toLocaleString()} chars
            </span>
          </div>
          <div className="flex items-center justify-between py-2">
            <span className="text-zinc-500 dark:text-zinc-400">
              Request cooldown
            </span>
            <span className="font-mono tabular-nums text-zinc-900 dark:text-white">
              {status.limits.cooldownMs > 0
                ? `${(status.limits.cooldownMs / 1000).toFixed(1)}s`
                : "None"}
            </span>
          </div>
        </div>
      </div>

      {/* Separate Personal AI Tracking Summary */}
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-white px-4 py-3 text-xs dark:border-white/10 dark:bg-[#171a22]">
        <div className="min-w-0">
          <p className="font-semibold text-zinc-900 dark:text-white">
            Personal AI (BYOK) Today
          </p>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            Tracked separately — does not count toward JARVIS AI limits
          </p>
        </div>
        <span className="shrink-0 font-mono font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
          {personalUsage.totalRequests} req
        </span>
      </div>

      {/* Reserved Future Rewarded Ad Placement (disabled, non-interactive placeholder) */}
      <AdPlacementContainer placementId="managed_ai_rewarded_slot" mode="placeholder" />

      {/* Honest Security & Upstream Rate-Limit Note */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-zinc-200 bg-zinc-50 p-3.5 text-xs leading-relaxed text-zinc-600 dark:border-white/10 dark:bg-[#171a22]/80 dark:text-zinc-300">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400" />
        <div className="space-y-1">
          <p>
            JARVIS Managed AI routes requests across app-managed services without requiring your own API keys.
          </p>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {status.note} Upstream AI providers still enforce their own free-tier and rate limits, so temporary throttling can occur during heavy traffic. Credentials remain strictly server-side.
          </p>
        </div>
      </div>
    </div>
  );
}

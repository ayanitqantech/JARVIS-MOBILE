import { BookOpen, CheckCircle2, ShieldAlert, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  getDatasetStatus,
  verifyDatasetIntegrity,
} from "../../services/knowledge/builtin/retrievalEngine";
import type { BuiltinDatasetStatus } from "../../services/knowledge/builtin/types";
import { formatBytesCompact } from "../../services/storageBudgetService";
import {
  UI_ALERT_ERR,
  UI_ALERT_OK,
  UI_ALERT_WARN,
  UI_BTN_SECONDARY,
  UI_CARD,
  UI_INSET,
} from "./uiTokens";

function formatRevisionDate(iso: string | null): string {
  if (!iso) return "Unavailable";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso.slice(0, 10);
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export function BuiltInKnowledgeSection() {
  const [status, setStatus] = useState<BuiltinDatasetStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getDatasetStatus();
      setStatus(next);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleVerifyIntegrity = async () => {
    setVerifying(true);
    try {
      await verifyDatasetIntegrity();
      await loadStatus();
    } finally {
      setVerifying(false);
    }
  };

  const state = status?.state ?? "unverified";
  const statusLabel =
    loading
      ? "Loading…"
      : !status?.available
        ? "Unavailable"
        : state === "verified"
          ? "Verified"
          : state === "corrupted"
            ? "Integrity Warning"
            : state === "missing"
              ? "Missing Shards"
              : "Ready (Unverified)";

  const alertTone =
    state === "verified"
      ? UI_ALERT_OK
      : state === "corrupted" || state === "missing"
        ? UI_ALERT_ERR
        : UI_ALERT_WARN;

  return (
    <section className={`${UI_CARD} space-y-3`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[var(--jarvis-accent)]" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">
              Built-in Offline Knowledge
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Permanent open-license knowledge stored inside the app. Not removed when clearing temporary cache.
          </p>
        </div>
        <button
          type="button"
          disabled={verifying || loading}
          onClick={() => void handleVerifyIntegrity()}
          className={UI_BTN_SECONDARY}
        >
          <ShieldCheck className={`h-3.5 w-3.5 ${verifying ? "animate-pulse" : ""}`} />
          <span>{verifying ? "Verifying…" : "Verify"}</span>
        </button>
      </div>

      {status?.available ? (
        <>
          <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
            <div className={`${UI_INSET} p-2.5`}>
              <p className="text-zinc-500 dark:text-zinc-400">Documents</p>
              <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-white">
                {status.totalDocuments}
              </p>
            </div>
            <div className={`${UI_INSET} p-2.5`}>
              <p className="text-zinc-500 dark:text-zinc-400">Facts (CC0)</p>
              <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-white">
                {status.totalFacts}
              </p>
            </div>
            <div className={`${UI_INSET} p-2.5`}>
              <p className="text-zinc-500 dark:text-zinc-400">Packed Size</p>
              <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-white">
                {formatBytesCompact(status.totalCompressedBytes)}
              </p>
            </div>
            <div className={`${UI_INSET} p-2.5`}>
              <p className="text-zinc-500 dark:text-zinc-400">Languages</p>
              <p className="mt-0.5 font-mono text-sm font-semibold text-zinc-900 dark:text-white">
                {status.languages.map((l) => l.toUpperCase()).join(" / ")}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
            <span>
              Version <strong className="font-mono text-zinc-800 dark:text-zinc-200">{status.datasetVersion}</strong>
              {" · "}Coverage through {status.coverageThrough}
            </span>
            <span>
              Updated {formatRevisionDate(status.lastUpdated)} ·{" "}
              {status.offlineReady ? "Offline Ready" : "Offline Unavailable (Integrity Issue)"}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
            {status.categories.map((cat) => (
              <div
                key={cat.id}
                className="flex items-center justify-between rounded-lg border border-zinc-200/70 bg-white/60 px-2.5 py-1.5 text-[11px] dark:border-white/10 dark:bg-white/[0.03]"
              >
                <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">
                  {cat.label}
                </span>
                <span className="ml-2 shrink-0 font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                  {cat.documents}d · {cat.facts}f
                </span>
              </div>
            ))}
          </div>

          <div className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] ${alertTone}`}>
            {state === "verified" ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <div className="min-w-0">
              <p className="font-semibold">Status: {statusLabel}</p>
              {status.lastIntegrityCheck ? (
                <p className="opacity-90">
                  {status.lastIntegrityCheck.manifestVerified === false
                    ? `Manifest check failed: ${status.lastIntegrityCheck.manifestError || "checksum mismatch"}.`
                    : `${status.lastIntegrityCheck.verifiedShards} / ${status.lastIntegrityCheck.totalShards} shards passed SHA-256 verification${status.lastIntegrityCheck.manifestVerified ? " (manifest verified)." : "."}`}
                  {status.lastIntegrityCheck.failedShards.length > 0 &&
                    ` Failed: ${status.lastIntegrityCheck.failedShards
                      .map((f) => `${f.category}${f.error ? ` (${f.error})` : ""}`)
                      .join(", ")}.`}
                </p>
              ) : (
                <p className="opacity-90">
                  Click Verify to run SHA-256 checksum validation on the manifest and all packaged offline shards.
                </p>
              )}
            </div>
          </div>
        </>
      ) : (
        <div
          className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] ${
            state === "corrupted" || state === "missing" || state === "error"
              ? UI_ALERT_ERR
              : UI_ALERT_WARN
          }`}
        >
          {!loading && <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
          <div className="min-w-0">
            <p className="font-semibold">{loading ? "Loading…" : `Status: ${statusLabel}`}</p>
            <p className="opacity-90">
              {loading
                ? "Loading built-in knowledge manifest…"
                : status?.lastIntegrityCheck?.manifestError ||
                  status?.error ||
                  "Built-in offline knowledge package is not available in this build."}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

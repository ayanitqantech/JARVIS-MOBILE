import { Brain, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  getNeuralSettings,
  saveNeuralSettings,
} from "../../services/localAccountStore";
import {
  clearNeuralTraces,
  getNeuralTraces,
} from "../../services/neural/neuralController";
import {
  getAllQuotaStates,
  resetSlotAttention,
} from "../../services/quotaManager";
import type {
  NeuralExecutionTrace,
  NeuralSettings,
  QuotaSlotState,
} from "../../types/jarvis";
import { UI_ALERT_OK, UI_CARD, UI_INSET } from "./uiTokens";

interface NeuralManagementPanelProps {
  uid: string;
}

export function NeuralManagementPanel({ uid }: NeuralManagementPanelProps) {
  const [neural, setNeural] = useState<NeuralSettings>(() =>
    getNeuralSettings(uid)
  );
  const [quotas, setQuotas] = useState<QuotaSlotState[]>(() =>
    getAllQuotaStates(uid)
  );
  const [traces, setTraces] = useState<NeuralExecutionTrace[]>(() =>
    getNeuralTraces(uid)
  );

  const refresh = useCallback(() => {
    setNeural(getNeuralSettings(uid));
    setQuotas(getAllQuotaStates(uid));
    setTraces(getNeuralTraces(uid));
  }, [uid]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const updateNeural = (patch: Partial<NeuralSettings>) => {
    const next = saveNeuralSettings(uid, patch);
    setNeural(next);
  };

  return (
    <div className="space-y-4">
      {/* Privacy & Routing Policy */}
      <div className={`${UI_CARD} space-y-3.5`}>
        <div className="flex items-start gap-2.5">
          <Brain className="h-5 w-5 text-[var(--jarvis-accent)] shrink-0 mt-0.5" />
          <div className="min-w-0">
            <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-white">
              JARVIS Neural Management Layer
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Controls request classification, capability routing, memory injection, secret/PII redaction, and quota failover locally before any external request leaves this device.
            </p>
          </div>
        </div>

        <label className="flex items-center justify-between gap-3 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer">
          <span>Redact sensitive secrets &amp; PII outbound</span>
          <input
            type="checkbox"
            checked={neural.enablePrivacyRedaction}
            onChange={(e) =>
              updateNeural({ enablePrivacyRedaction: e.target.checked })
            }
            className="h-4 w-4 shrink-0 accent-[var(--jarvis-accent)]"
          />
        </label>

        <label className="flex items-center justify-between gap-3 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer">
          <span>Auto-fallback only to compatible providers on 429/unsupported</span>
          <input
            type="checkbox"
            checked={neural.enableProviderFallback}
            onChange={(e) =>
              updateNeural({ enableProviderFallback: e.target.checked })
            }
            className="h-4 w-4 shrink-0 accent-[var(--jarvis-accent)]"
          />
        </label>

        <label className="flex items-center justify-between gap-3 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer">
          <span>Inject relevant local memories in Chat</span>
          <input
            type="checkbox"
            checked={neural.includeMemoryInChat}
            onChange={(e) =>
              updateNeural({ includeMemoryInChat: e.target.checked })
            }
            className="h-4 w-4 shrink-0 accent-[var(--jarvis-accent)]"
          />
        </label>

        <label className="flex items-center justify-between gap-3 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer">
          <span>Inject relevant local memories in Voice Mode</span>
          <input
            type="checkbox"
            checked={neural.includeMemoryInVoice}
            onChange={(e) =>
              updateNeural({ includeMemoryInVoice: e.target.checked })
            }
            className="h-4 w-4 shrink-0 accent-[var(--jarvis-accent)]"
          />
        </label>

        <div className="space-y-1.5">
          <div className="flex justify-between text-xs">
            <span className="text-zinc-700 dark:text-zinc-300">Max Context Turns Sent</span>
            <span className="font-mono text-[var(--jarvis-accent-text)]">
              {neural.maxContextTurns} turns
            </span>
          </div>
          <input
            type="range"
            min={2}
            max={20}
            value={neural.maxContextTurns}
            onChange={(e) =>
              updateNeural({ maxContextTurns: Number(e.target.value) })
            }
            className="w-full accent-[var(--jarvis-accent)]"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between text-xs">
            <span className="text-zinc-700 dark:text-zinc-300">
              Max Retrieved Memories / Turn
            </span>
            <span className="font-mono text-[var(--jarvis-accent-text)]">
              {neural.maxRetrievedMemories} items
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={10}
            value={neural.maxRetrievedMemories}
            onChange={(e) =>
              updateNeural({ maxRetrievedMemories: Number(e.target.value) })
            }
            className="w-full accent-[var(--jarvis-accent)]"
          />
        </div>
      </div>

      {/* Outbound Privacy Guarantees */}
      <div className={`rounded-2xl border p-3.5 flex items-start gap-2.5 text-xs ${UI_ALERT_OK}`}>
        <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-300 mt-0.5" />
        <p className="leading-relaxed">
          Never transmitted externally: Firebase UID, email address, full memory vault, backup records, OAuth access tokens, or API keys.
        </p>
      </div>

      {/* Central Quota & Rate-Limit Monitor */}
      <div className={`${UI_CARD} space-y-3`}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
            Quota &amp; Rate-Limit States
          </h3>
          <button
            type="button"
            onClick={refresh}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 px-2.5 py-1 text-[11px] text-zinc-700 hover:bg-zinc-200/80 dark:border-white/10 dark:bg-white/6 dark:text-zinc-300 dark:hover:bg-white/12 transition-colors"
          >
            <RefreshCw className="h-3 w-3" />
            <span>Refresh</span>
          </button>
        </div>

        <div className="space-y-2">
          {quotas
            .filter((q) => q.requestCount > 0 || q.availability !== "ready")
            .map((q) => (
              <div key={q.slotId} className={`${UI_INSET} p-3 text-xs space-y-1`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-medium text-zinc-900 dark:text-white truncate">
                    {q.slotId}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={
                        q.availability === "ready"
                          ? "text-emerald-600 dark:text-emerald-300"
                          : q.availability === "cooldown"
                            ? "text-amber-600 dark:text-amber-300"
                            : "text-rose-600 dark:text-rose-300"
                      }
                    >
                      {q.availability}
                    </span>
                    {q.availability !== "ready" && (
                      <button
                        type="button"
                        onClick={() => {
                          resetSlotAttention(uid, q.slotId);
                          refresh();
                        }}
                        className="rounded bg-zinc-200 px-2 py-0.5 text-[10px] text-zinc-800 dark:bg-white/10 dark:text-zinc-200"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Requests: {q.requestCount} · OK: {q.successCount} · Failures:{" "}
                  {q.failureCount} · 429s: {q.rateLimitCount}
                </p>
                {q.lastErrorMessage && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-300 break-words">
                    {q.lastErrorMessage}
                  </p>
                )}
              </div>
            ))}
          {quotas.every((q) => q.requestCount === 0 && q.availability === "ready") && (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              No requests recorded in this session yet. All configured slots are ready.
            </p>
          )}
        </div>
      </div>

      {/* Neural Execution Traces */}
      <div className={`${UI_CARD} space-y-3`}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
            Recent Routing Decisions
          </h3>
          {traces.length > 0 && (
            <button
              type="button"
              onClick={() => {
                clearNeuralTraces(uid);
                refresh();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 px-2.5 py-1 text-[11px] text-zinc-700 hover:bg-zinc-200/80 dark:border-white/10 dark:bg-white/6 dark:text-zinc-300 dark:hover:bg-white/12 transition-colors"
            >
              <Trash2 className="h-3 w-3" />
              <span>Clear</span>
            </button>
          )}
        </div>

        {traces.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Send a message or generate an image to inspect local neural routing decisions.
          </p>
        ) : (
          <div className="space-y-2">
            {traces.slice(0, 8).map((t) => (
              <div key={t.id} className={`${UI_INSET} p-2.5 text-[11px] space-y-1`}>
                <div className="flex items-center justify-between gap-2 text-zinc-800 dark:text-zinc-200">
                  <span className="font-semibold truncate">
                    {t.classification} → {t.selectedProvider}
                  </span>
                  <span
                    className={
                      t.outcome === "success"
                        ? "text-emerald-600 dark:text-emerald-300 shrink-0"
                        : t.outcome === "blocked"
                          ? "text-amber-600 dark:text-amber-300 shrink-0"
                          : "text-rose-600 dark:text-rose-300 shrink-0"
                    }
                  >
                    {t.outcome}
                  </span>
                </div>
                <p className="text-zinc-500 dark:text-zinc-400 break-words">
                  Model: {t.selectedModel} · Memories: {t.memoriesInjected} · Turns:{" "}
                  {t.historyTurnsSent} · Redactions: {t.redactionCount}
                  {t.fallbackTriggered ? " · Fallback used" : ""}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

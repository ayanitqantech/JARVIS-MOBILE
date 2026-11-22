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
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3.5">
        <div className="flex items-start gap-2.5">
          <Brain className="h-5 w-5 text-sky-400 shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-sm font-semibold text-white">
              JARVIS Neural Management Layer
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Controls request classification, capability routing, memory injection, secret/PII redaction, and quota failover locally before any external request leaves this device.
            </p>
          </div>
        </div>

        <label className="flex items-center justify-between gap-3 text-xs text-slate-200 cursor-pointer">
          <span>Redact sensitive secrets &amp; PII outbound</span>
          <input
            type="checkbox"
            checked={neural.enablePrivacyRedaction}
            onChange={(e) =>
              updateNeural({ enablePrivacyRedaction: e.target.checked })
            }
            className="h-4 w-4 accent-sky-400"
          />
        </label>

        <label className="flex items-center justify-between gap-3 text-xs text-slate-200 cursor-pointer">
          <span>Auto-fallback only to compatible providers on 429/unsupported</span>
          <input
            type="checkbox"
            checked={neural.enableProviderFallback}
            onChange={(e) =>
              updateNeural({ enableProviderFallback: e.target.checked })
            }
            className="h-4 w-4 accent-sky-400"
          />
        </label>

        <label className="flex items-center justify-between gap-3 text-xs text-slate-200 cursor-pointer">
          <span>Inject relevant local memories in Chat</span>
          <input
            type="checkbox"
            checked={neural.includeMemoryInChat}
            onChange={(e) =>
              updateNeural({ includeMemoryInChat: e.target.checked })
            }
            className="h-4 w-4 accent-sky-400"
          />
        </label>

        <label className="flex items-center justify-between gap-3 text-xs text-slate-200 cursor-pointer">
          <span>Inject relevant local memories in Voice Mode</span>
          <input
            type="checkbox"
            checked={neural.includeMemoryInVoice}
            onChange={(e) =>
              updateNeural({ includeMemoryInVoice: e.target.checked })
            }
            className="h-4 w-4 accent-sky-400"
          />
        </label>

        <div className="space-y-1.5">
          <div className="flex justify-between text-xs">
            <span className="text-slate-300">Max Context Turns Sent</span>
            <span className="font-mono text-sky-300">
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
            className="w-full accent-sky-400"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between text-xs">
            <span className="text-slate-300">Max Retrieved Memories / Turn</span>
            <span className="font-mono text-sky-300">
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
            className="w-full accent-sky-400"
          />
        </div>
      </div>

      {/* Outbound Privacy Guarantees */}
      <div className="rounded-2xl border border-emerald-400/20 bg-emerald-500/5 p-3.5 flex items-start gap-2.5 text-xs text-emerald-100">
        <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-300 mt-0.5" />
        <p className="leading-relaxed">
          Never transmitted externally: Firebase UID, email address, full memory vault, backup records, OAuth access tokens, or API keys.
        </p>
      </div>

      {/* Central Quota & Rate-Limit Monitor */}
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">
            Quota &amp; Rate-Limit States
          </h3>
          <button
            type="button"
            onClick={refresh}
            className="inline-flex items-center gap-1 rounded-lg bg-white/5 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-white/10"
          >
            <RefreshCw className="h-3 w-3" />
            <span>Refresh</span>
          </button>
        </div>

        <div className="space-y-2">
          {quotas
            .filter((q) => q.requestCount > 0 || q.availability !== "ready")
            .map((q) => (
              <div
                key={q.slotId}
                className="rounded-xl border border-white/8 bg-[#040B18] p-3 text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-medium text-white">
                    {q.slotId}
                  </span>
                  <div className="flex items-center gap-2">
                    <span
                      className={
                        q.availability === "ready"
                          ? "text-emerald-300"
                          : q.availability === "cooldown"
                            ? "text-amber-300"
                            : "text-rose-300"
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
                        className="rounded bg-white/10 px-2 py-0.5 text-[10px] text-slate-200"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-slate-400">
                  Requests: {q.requestCount} · OK: {q.successCount} · Failures:{" "}
                  {q.failureCount} · 429s: {q.rateLimitCount}
                </p>
                {q.lastErrorMessage && (
                  <p className="text-[11px] text-rose-300 break-words">
                    {q.lastErrorMessage}
                  </p>
                )}
              </div>
            ))}
          {quotas.every((q) => q.requestCount === 0 && q.availability === "ready") && (
            <p className="text-xs text-slate-400">
              No requests recorded in this session yet. All configured slots are ready.
            </p>
          )}
        </div>
      </div>

      {/* Neural Execution Traces */}
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">
            Recent Routing Decisions
          </h3>
          {traces.length > 0 && (
            <button
              type="button"
              onClick={() => {
                clearNeuralTraces(uid);
                refresh();
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-white/5 px-2.5 py-1 text-[11px] text-slate-300"
            >
              <Trash2 className="h-3 w-3" />
              <span>Clear</span>
            </button>
          )}
        </div>

        {traces.length === 0 ? (
          <p className="text-xs text-slate-400">
            Send a message or generate an image to inspect local neural routing decisions.
          </p>
        ) : (
          <div className="space-y-2">
            {traces.slice(0, 8).map((t) => (
              <div
                key={t.id}
                className="rounded-xl border border-white/8 bg-[#040B18] p-2.5 text-[11px] space-y-1"
              >
                <div className="flex items-center justify-between text-slate-200">
                  <span className="font-semibold">
                    {t.classification} → {t.selectedProvider}
                  </span>
                  <span
                    className={
                      t.outcome === "success"
                        ? "text-emerald-300"
                        : t.outcome === "blocked"
                          ? "text-amber-300"
                          : "text-rose-300"
                    }
                  >
                    {t.outcome}
                  </span>
                </div>
                <p className="text-slate-400 break-words">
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

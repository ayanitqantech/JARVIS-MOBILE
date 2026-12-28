import { ArrowDown, ArrowUp, Database, Globe, KeyRound, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { getFreshIdToken } from "../../services/authRepository";
import {
  clearUserKnowledgeCache,
  getUserKnowledgeCacheStats,
} from "../../services/knowledge/knowledgeCache";
import type { SearchUsageSnapshot } from "../../services/knowledge/searchPlanConfig";
import {
  deleteSearchByokKey,
  listPublicSearchProviderViews,
  loadSearchPreferences,
  saveSearchByokKey,
  saveSearchPreferences,
  testSearchProviderByokKey,
  type PublicSearchProviderView,
} from "../../services/knowledge/searchProviderSettings";
import {
  buildDefaultFreeUsageSnapshot,
  fetchBackendSearchUsage,
  getCachedSearchUsage,
} from "../../services/knowledge/searchQuotaClient";
import { formatBytesCompact } from "../../services/storageBudgetService";
import { validateCustomHttpsEndpoint } from "../../services/agents/searchProviders/httpHelpers";
import { BuiltInKnowledgeSection } from "./BuiltInKnowledgeSection";
import {
  UI_ALERT_ERR,
  UI_ALERT_OK,
  UI_ALERT_WARN,
  UI_BTN_DANGER_SOFT,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_CARD,
  UI_INPUT_SM,
  UI_INSET,
  UI_LABEL,
} from "./uiTokens";

interface SearchKnowledgePanelProps {
  uid: string;
  isAnonymous: boolean;
}

function formatUtcReset(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
      timeZoneName: "short",
    });
  } catch {
    return iso;
  }
}

export function SearchKnowledgePanel({ uid, isAnonymous }: SearchKnowledgePanelProps) {
  const [usage, setUsage] = useState<SearchUsageSnapshot>(
    () => getCachedSearchUsage(uid) || buildDefaultFreeUsageSnapshot()
  );
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageNotice, setUsageNotice] = useState<string | null>(null);

  const [providers, setProviders] = useState<PublicSearchProviderView[]>([]);
  const [customSearxngUrl, setCustomSearxngUrl] = useState<string>("");
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [providerMsg, setProviderMsg] = useState<{
    id: string;
    ok: boolean;
    text: string;
  } | null>(null);

  const [cacheStats, setCacheStats] = useState<{ entryCount: number; estimatedBytes: number }>({
    entryCount: 0,
    estimatedBytes: 0,
  });
  const [clearingCache, setClearingCache] = useState(false);

  const refreshProviders = useCallback(async () => {
    const prefs = loadSearchPreferences(uid);
    setCustomSearxngUrl(prefs.customSearxngUrl);
    const list = await listPublicSearchProviderViews(uid);
    setProviders(list);
  }, [uid]);

  const refreshCacheStats = useCallback(async () => {
    const stats = await getUserKnowledgeCacheStats(uid).catch(() => ({
      entryCount: 0,
      estimatedBytes: 0,
    }));
    setCacheStats(stats);
  }, [uid]);

  const refreshUsage = useCallback(async () => {
    setUsageLoading(true);
    setUsageNotice(null);
    try {
      const idToken = await getFreshIdToken(false);
      const res = await fetchBackendSearchUsage({ uid, idToken });
      if (res.ok) {
        setUsage(res.usage);
      } else {
        setUsageNotice(res.error);
      }
    } catch {
      setUsageNotice("Sign in to refresh live search quota usage.");
    } finally {
      setUsageLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    setUsage(getCachedSearchUsage(uid) || buildDefaultFreeUsageSnapshot());
    void refreshProviders();
    void refreshCacheStats();
  }, [uid, refreshProviders, refreshCacheStats]);

  const persistProviderOrder = async (next: PublicSearchProviderView[]) => {
    const prefs = loadSearchPreferences(uid);
    const updatedProviders = { ...prefs.providers };
    next.forEach((p, idx) => {
      updatedProviders[p.id] = {
        enabled: p.enabled,
        priority: (idx + 1) * 10,
        credentialMode: p.credentialMode,
      };
    });
    saveSearchPreferences(uid, {
      ...prefs,
      providers: updatedProviders,
    });
    await refreshProviders();
  };

  const handleToggleProvider = async (id: string, nextEnabled: boolean) => {
    const prefs = loadSearchPreferences(uid);
    const existing = prefs.providers[id];
    if (!existing) return;
    saveSearchPreferences(uid, {
      ...prefs,
      providers: {
        ...prefs.providers,
        [id]: { ...existing, enabled: nextEnabled },
      },
    });
    await refreshProviders();
  };

  const handleMoveProvider = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= providers.length) return;
    const copy = [...providers];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    await persistProviderOrder(copy);
  };

  const handleSaveSearxngUrl = async () => {
    const trimmed = customSearxngUrl.trim();
    if (trimmed && !validateCustomHttpsEndpoint(trimmed)) {
      setProviderMsg({
        id: "custom_searxng",
        ok: false,
        text: "Custom SearXNG URL must be a valid HTTPS endpoint.",
      });
      return;
    }
    const prefs = loadSearchPreferences(uid);
    saveSearchPreferences(uid, {
      ...prefs,
      customSearxngUrl: trimmed,
    });
    setProviderMsg({
      id: "custom_searxng",
      ok: true,
      text: trimmed ? "Custom HTTPS endpoint saved." : "Custom endpoint cleared.",
    });
    await refreshProviders();
  };

  const handleSaveKey = async (id: "firecrawl" | "tavily" | "exa") => {
    const raw = (keyDrafts[id] || "").trim();
    if (!raw) {
      setProviderMsg({ id, ok: false, text: "Enter an API key before saving." });
      return;
    }
    setBusyProvider(id);
    setProviderMsg(null);
    try {
      await saveSearchByokKey(uid, id, raw);
      setKeyDrafts((prev) => ({ ...prev, [id]: "" }));
      setProviderMsg({
        id,
        ok: true,
        text: "Key saved in secure device storage (BYOK mode active).",
      });
      await refreshProviders();
    } catch (err) {
      setProviderMsg({
        id,
        ok: false,
        text: err instanceof Error ? err.message : "Failed to save key.",
      });
    } finally {
      setBusyProvider(null);
    }
  };

  const handleTestKey = async (id: "firecrawl" | "tavily" | "exa") => {
    const candidateKey = (keyDrafts[id] || "").trim() || undefined;
    setBusyProvider(id);
    setProviderMsg(null);
    try {
      const res = await testSearchProviderByokKey({
        uid,
        providerId: id,
        candidateKey,
      });
      setProviderMsg({ id, ok: res.ok, text: res.message });
    } finally {
      setBusyProvider(null);
    }
  };

  const handleDeleteKey = async (id: "firecrawl" | "tavily" | "exa") => {
    setBusyProvider(id);
    setProviderMsg(null);
    try {
      await deleteSearchByokKey(uid, id);
      setKeyDrafts((prev) => ({ ...prev, [id]: "" }));
      setProviderMsg({ id, ok: true, text: "Saved BYOK key removed." });
      await refreshProviders();
    } finally {
      setBusyProvider(null);
    }
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    try {
      await clearUserKnowledgeCache(uid);
      await refreshCacheStats();
    } finally {
      setClearingCache(false);
    }
  };

  const dailyPct =
    usage.dailyLimit > 0
      ? Math.min(100, Math.round((usage.dailyUsed / usage.dailyLimit) * 100))
      : 0;
  const monthlyPct =
    usage.monthlyLimit > 0
      ? Math.min(100, Math.round((usage.monthlyUsed / usage.monthlyLimit) * 100))
      : 0;

  return (
    <div className="space-y-4">
      {/* Permanent Built-in Offline Knowledge Card */}
      <BuiltInKnowledgeSection />

      {/* Managed Search Quota Card */}
      <section className={`${UI_CARD} space-y-3`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-[var(--jarvis-accent)]" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">
                Search Usage ({usage.planLabel})
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Logical searches enforced on the backend. Multi-provider failover counts as 1 search.
            </p>
          </div>
          <button
            type="button"
            disabled={usageLoading}
            onClick={() => void refreshUsage()}
            className={UI_BTN_SECONDARY}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${usageLoading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className={`${UI_INSET} p-3 space-y-1.5`}>
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-700 dark:text-zinc-300">Daily Limit</span>
              <span className="font-mono tabular-nums font-semibold text-zinc-900 dark:text-white">
                {usage.dailyUsed} / {usage.dailyLimit}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
              <div
                className="h-full rounded-full bg-[var(--jarvis-accent)] transition-all"
                style={{ width: `${dailyPct}%` }}
              />
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {usage.dailyRemaining} remaining · resets {formatUtcReset(usage.dailyResetAt)}
            </p>
          </div>

          <div className={`${UI_INSET} p-3 space-y-1.5`}>
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-700 dark:text-zinc-300">Monthly Limit</span>
              <span className="font-mono tabular-nums font-semibold text-zinc-900 dark:text-white">
                {usage.monthlyUsed} / {usage.monthlyLimit}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
              <div
                className="h-full rounded-full bg-[var(--jarvis-accent)] transition-all"
                style={{ width: `${monthlyPct}%` }}
              />
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {usage.monthlyRemaining} remaining · resets {formatUtcReset(usage.monthlyResetAt)}
            </p>
          </div>
        </div>

        {isAnonymous && (
          <div className={`rounded-xl border px-3 py-2 text-[11px] ${UI_ALERT_WARN}`}>
            Guest sessions share a temporary UID. Create an account to preserve your search history and quota record across devices.
          </div>
        )}

        {usageNotice && (
          <div className={`rounded-xl border px-3 py-2 text-[11px] ${UI_ALERT_WARN}`}>
            {usageNotice}
          </div>
        )}
      </section>

      {/* Multi-Provider Registry & BYOK Search Keys */}
      <section className={`${UI_CARD} space-y-3`}>
        <div>
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--jarvis-accent)]" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">
              Search Providers &amp; Priority
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Personal BYOK search keys stay exclusively in device secure storage and never fall back silently to managed credits.
          </p>
        </div>

        <div className="space-y-2.5">
          {providers.map((provider, idx) => {
            const isByokEditable =
              provider.id === "firecrawl" ||
              provider.id === "tavily" ||
              provider.id === "exa";
            const msg = providerMsg?.id === provider.id ? providerMsg : null;
            const modeLabel =
              provider.credentialMode === "byok"
                ? "BYOK"
                : provider.credentialMode === "managed"
                  ? "Managed"
                  : "Keyless";

            return (
              <div key={provider.id} className={`${UI_INSET} p-3 space-y-2.5`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-white">
                        {idx + 1}. {provider.label}
                      </span>
                      <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                        {modeLabel}
                      </span>
                      {provider.supportsNews && (
                        <span className="text-[11px] text-emerald-700 dark:text-emerald-300">
                          News
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                      {provider.licenseNote} {provider.freeTierNote}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Move ${provider.label} up`}
                      disabled={idx === 0}
                      onClick={() => void handleMoveProvider(idx, -1)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 disabled:opacity-40 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${provider.label} down`}
                      disabled={idx === providers.length - 1}
                      onClick={() => void handleMoveProvider(idx, 1)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 disabled:opacity-40 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={provider.enabled}
                      aria-label={`Toggle ${provider.label}`}
                      onClick={() => void handleToggleProvider(provider.id, !provider.enabled)}
                      className={`ml-1 inline-flex h-8 min-w-[54px] items-center justify-center rounded-lg border px-2 text-[11px] font-semibold transition-colors ${
                        provider.enabled
                          ? "border-[var(--jarvis-accent)] bg-[var(--jarvis-accent)] text-white"
                          : "border-zinc-200 bg-white text-zinc-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300"
                      }`}
                    >
                      {provider.enabled ? "On" : "Off"}
                    </button>
                  </div>
                </div>

                {provider.id === "custom_searxng" && (
                  <div className="space-y-2 border-t border-zinc-200/70 pt-2 dark:border-white/10">
                    <label className={UI_LABEL} htmlFor="searxng-url">
                      HTTPS Instance URL
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        id="searxng-url"
                        type="url"
                        value={customSearxngUrl}
                        onChange={(e) => setCustomSearxngUrl(e.target.value)}
                        placeholder="https://search.example.com"
                        className={UI_INPUT_SM}
                      />
                      <button
                        type="button"
                        onClick={() => void handleSaveSearxngUrl()}
                        className={UI_BTN_PRIMARY}
                      >
                        Save
                      </button>
                    </div>
                  </div>
                )}

                {isByokEditable && (
                  <div className="space-y-2 border-t border-zinc-200/70 pt-2 dark:border-white/10">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-zinc-600 dark:text-zinc-300">
                        Personal API Key (BYOK)
                      </span>
                      {provider.hasByokKey && (
                        <span className="font-mono text-emerald-700 dark:text-emerald-300">
                          Saved: {provider.maskedKey}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="password"
                        autoComplete="off"
                        value={keyDrafts[provider.id] || ""}
                        onChange={(e) =>
                          setKeyDrafts((prev) => ({
                            ...prev,
                            [provider.id]: e.target.value,
                          }))
                        }
                        placeholder={
                          provider.hasByokKey
                            ? "Enter new key to replace saved key"
                            : `Enter ${provider.label} API key`
                        }
                        className={UI_INPUT_SM}
                      />
                      <div className="flex shrink-0 gap-1.5">
                        <button
                          type="button"
                          disabled={busyProvider === provider.id}
                          onClick={() =>
                            void handleSaveKey(provider.id as "firecrawl" | "tavily" | "exa")
                          }
                          className={UI_BTN_PRIMARY}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          disabled={busyProvider === provider.id}
                          onClick={() =>
                            void handleTestKey(provider.id as "firecrawl" | "tavily" | "exa")
                          }
                          className={UI_BTN_SECONDARY}
                        >
                          Test
                        </button>
                        {provider.hasByokKey && (
                          <button
                            type="button"
                            disabled={busyProvider === provider.id}
                            aria-label={`Remove ${provider.label} key`}
                            onClick={() =>
                              void handleDeleteKey(provider.id as "firecrawl" | "tavily" | "exa")
                            }
                            className={UI_BTN_DANGER_SOFT}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {msg && (
                  <div
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                      msg.ok ? UI_ALERT_OK : UI_ALERT_ERR
                    }`}
                  >
                    {msg.text}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Local Knowledge Cache Card */}
      <section className={`${UI_CARD} space-y-3`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-[var(--jarvis-accent)]" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">
                Local Knowledge Cache
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Deduplicated on-device cache used for offline fallback. Cached results are always labeled clearly.
            </p>
          </div>
          <button
            type="button"
            disabled={clearingCache || cacheStats.entryCount === 0}
            onClick={() => void handleClearCache()}
            className={UI_BTN_DANGER_SOFT}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{clearingCache ? "Clearing…" : "Clear Cache"}</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className={`${UI_INSET} p-3`}>
            <p className="text-zinc-500 dark:text-zinc-400">Cached Entries</p>
            <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-white">
              {cacheStats.entryCount}
            </p>
          </div>
          <div className={`${UI_INSET} p-3`}>
            <p className="text-zinc-500 dark:text-zinc-400">Estimated Size</p>
            <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-white">
              {formatBytesCompact(cacheStats.estimatedBytes)}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

import { AlertCircle, ExternalLink, Globe, Info } from "lucide-react";
import { sanitizeAgentSourceUrl, type AgentMetaJsonPayload } from "../../services/agents/resultFormatter";
import { openExternalUrl } from "../../services/platform/externalBrowser";

interface WebSearchSourcesCardProps {
  agentMeta: AgentMetaJsonPayload;
}

function getHostnameLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return rawUrl;
  }
}

function formatShortTimestamp(raw?: string): string {
  if (!raw) return "";
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return "";
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

/**
 * Compact, mobile-safe source & attribution card rendered below assistant
 * responses backed by the `net.web_search` Agent.
 *
 * Security invariants:
 * - Zero direct provider/network calls.
 * - Filters every URL through `sanitizeAgentSourceUrl()` (HTTPS only).
 * - Opens links strictly via `openExternalUrl()` with `noopener,noreferrer`.
 * - Renders all text via escaped React JSX (zero raw HTML injection).
 */
export function WebSearchSourcesCard({ agentMeta }: WebSearchSourcesCardProps) {
  const safeSources = (agentMeta.sources || [])
    .map((item) => {
      const safeUrl = sanitizeAgentSourceUrl(item.url);
      if (!safeUrl) return null;
      return {
        ...item,
        url: safeUrl,
        host: item.domain?.trim() || getHostnameLabel(safeUrl),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const coverageNotice =
    typeof agentMeta.data?.coverageNotice === "string"
      ? agentMeta.data.coverageNotice.trim()
      : "";
  const isGeneralWebIndex =
    typeof agentMeta.data?.isGeneralWebIndex === "boolean"
      ? agentMeta.data.isGeneralWebIndex
      : false;
  const isCachedFallback =
    Boolean(agentMeta.data?.isCachedFallback) ||
    Boolean(agentMeta.cached?.hit) ||
    safeSources.some((s) => s.isCached === true);
  const safeAttributionUrl = agentMeta.attribution?.url
    ? sanitizeAgentSourceUrl(agentMeta.attribution.url)
    : null;

  const isError = !agentMeta.ok;
  const isEmpty = agentMeta.ok && safeSources.length === 0;

  return (
    <div
      className="mt-2 min-w-0 max-w-full rounded-xl border border-zinc-200 bg-zinc-50/90 p-3 text-xs text-zinc-700 dark:border-white/10 dark:bg-[#17191f] dark:text-zinc-300"
      aria-label="Web search sources"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-zinc-900 dark:text-zinc-100">
          {isError ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
          ) : (
            <Globe className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
          )}
          <span className="truncate">
            {isError
              ? "Search unavailable"
              : isEmpty
                ? "No matches found"
                : `Sources (${safeSources.length})`}
          </span>
        </div>
        {!isError && !isEmpty && (
          <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
            {isCachedFallback ? (
              <span className="font-medium text-amber-700 dark:text-amber-300">
                Offline cache
              </span>
            ) : isGeneralWebIndex ? (
              <span className="font-medium text-emerald-700 dark:text-emerald-300">
                Live
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <Info className="h-3 w-3 shrink-0" />
                <span>Encyclopedic / instant answers</span>
              </span>
            )}
          </div>
        )}
      </div>

      {isError && agentMeta.error?.userMessage && (
        <p className="mt-1.5 break-words leading-relaxed text-rose-700 dark:text-rose-300">
          {agentMeta.error.userMessage}
        </p>
      )}

      {safeSources.length > 0 && (
        <ul className="mt-2 max-h-60 space-y-1.5 overflow-y-auto pr-0.5">
          {safeSources.map((src, idx) => {
            const publishedLabel = formatShortTimestamp(src.publishedAt);
            const retrievedLabel = formatShortTimestamp(src.retrievedAt);
            const metaParts = [src.source, src.host];
            if (publishedLabel) metaParts.push(`Pub ${publishedLabel}`);
            else if (retrievedLabel) metaParts.push(`Fetched ${retrievedLabel}`);
            if (src.isCached) metaParts.push("Cached");
            return (
              <li key={`${src.url}-${idx}`} className="min-w-0">
                <button
                  type="button"
                  onClick={() => openExternalUrl(src.url)}
                  className="group flex w-full min-w-0 items-start justify-between gap-2 rounded-lg border border-zinc-200/80 bg-white px-2.5 py-2 text-left transition-colors hover:border-zinc-300 hover:bg-zinc-50 dark:border-white/10 dark:bg-[#1f222a] dark:hover:border-white/20 dark:hover:bg-[#252832]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="break-words font-medium leading-snug text-zinc-900 group-hover:underline dark:text-zinc-100">
                      {src.title}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                      {metaParts.join(" · ")}
                    </div>
                  </div>
                  <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400 transition-colors group-hover:text-zinc-700 dark:text-zinc-500 dark:group-hover:text-zinc-200" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {coverageNotice && !isError && (
        <p className="mt-2 break-words text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          {coverageNotice}
        </p>
      )}

      {agentMeta.attribution?.text && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
          <span className="break-words">{agentMeta.attribution.text}</span>
          {safeAttributionUrl && (
            <button
              type="button"
              onClick={() => openExternalUrl(safeAttributionUrl)}
              className="inline-flex items-center gap-0.5 underline hover:text-zinc-800 dark:hover:text-zinc-200"
            >
              <span>Attribution</span>
              <ExternalLink className="h-2.5 w-2.5 shrink-0" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

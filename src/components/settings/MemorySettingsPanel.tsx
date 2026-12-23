import {
  Edit3,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  getMemoryLimitsConfig,
  saveMemoryLimitsConfig,
} from "../../services/localAccountStore";
import {
  clearMemories,
  createMemory,
  deleteMemory,
  purgeExpiredMemories,
  searchMemories,
  updateMemory,
} from "../../services/memoryService";
import {
  formatBytesCompact,
  getStorageUsageReport,
} from "../../services/storageBudgetService";
import type {
  LocalMemoryItem,
  MemoryCategory,
  MemoryLimitsConfig,
} from "../../types/jarvis";
import {
  UI_ALERT_ERR,
  UI_ALERT_OK,
  UI_BTN_DANGER_SOFT,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_CARD,
  UI_CARD_COMPACT,
  UI_INPUT_SM,
  UI_SELECT_SM,
  UI_TEXTAREA,
} from "./uiTokens";

interface MemorySettingsPanelProps {
  uid: string;
}

const CATEGORIES: MemoryCategory[] = [
  "preference",
  "fact",
  "project",
  "workflow",
  "instruction",
  "note",
];

export function MemorySettingsPanel({ uid }: MemorySettingsPanelProps) {
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategory | "all">(
    "all"
  );
  const [memories, setMemories] = useState<LocalMemoryItem[]>([]);
  const [limits, setLimits] = useState<MemoryLimitsConfig>(() =>
    getMemoryLimitsConfig(uid)
  );
  const [usageLabel, setUsageLabel] = useState("");

  // Form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftContent, setDraftContent] = useState("");
  const [draftCategory, setDraftCategory] = useState<MemoryCategory>("note");
  const [draftTtlDays, setDraftTtlDays] = useState<string>("");
  const [draftPinned, setDraftPinned] = useState(false);
  const [formFeedback, setFormFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const reload = useCallback(() => {
    const items = searchMemories(uid, query, 200, categoryFilter);
    setMemories(items);
    const lim = getMemoryLimitsConfig(uid);
    setLimits(lim);
    const usage = getStorageUsageReport(uid);
    setUsageLabel(
      `${usage.memoriesCount}/${lim.maxItems} items · ${formatBytesCompact(
        usage.memoriesBytes
      )} / ${formatBytesCompact(lim.maxTotalBytes)}`
    );
  }, [uid, query, categoryFilter]);

  useEffect(() => {
    reload();
  }, [reload]);

  const resetForm = () => {
    setEditingId(null);
    setDraftContent("");
    setDraftCategory("note");
    setDraftTtlDays("");
    setDraftPinned(false);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFormFeedback(null);
    const parsedTtl =
      draftTtlDays.trim() === "" ? null : Number.parseInt(draftTtlDays, 10);

    try {
      if (editingId) {
        updateMemory(uid, editingId, {
          content: draftContent,
          category: draftCategory,
          pinned: draftPinned,
          ttlDays: Number.isFinite(parsedTtl) && (parsedTtl as number) > 0 ? parsedTtl : null,
        });
        setFormFeedback({ ok: true, text: "Memory updated locally." });
      } else {
        const res = createMemory(uid, {
          content: draftContent,
          category: draftCategory,
          pinned: draftPinned,
          ttlDays: Number.isFinite(parsedTtl) && (parsedTtl as number) > 0 ? parsedTtl : undefined,
        });
        setFormFeedback({
          ok: true,
          text: res.deduplicated
            ? "Duplicate merged into existing memory."
            : "Memory saved locally to this account.",
        });
      }
      resetForm();
      reload();
    } catch (err) {
      setFormFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Unable to save memory.",
      });
    }
  };

  return (
    <div className="space-y-4">
      <div className={`${UI_CARD} space-y-2`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-white">
            Local Personal Memory Vault
          </h2>
          <span className="font-mono text-[11px] text-[var(--jarvis-accent-text)]">
            {usageLabel}
          </span>
        </div>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Scoped strictly to your Firebase UID on this device. Only relevant memories are attached to AI prompts; sensitive secrets are automatically rejected.
        </p>
      </div>

      {/* Add / Edit Memory Form */}
      <form onSubmit={handleSave} className={`${UI_CARD} space-y-3`}>
        <p className="text-xs font-semibold text-zinc-900 dark:text-white">
          {editingId ? "Edit Memory Entry" : "Add Memory"}
        </p>

        {formFeedback && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs ${
              formFeedback.ok ? UI_ALERT_OK : UI_ALERT_ERR
            }`}
          >
            {formFeedback.text}
          </div>
        )}

        <textarea
          rows={2}
          value={draftContent}
          onChange={(e) => setDraftContent(e.target.value)}
          placeholder="e.g., I work as an Android engineer building Kotlin apps."
          className={UI_TEXTAREA}
        />

        <div className="grid grid-cols-2 gap-2">
          <select
            value={draftCategory}
            onChange={(e) => setDraftCategory(e.target.value as MemoryCategory)}
            className={UI_SELECT_SM}
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                Category: {c}
              </option>
            ))}
          </select>

          <input
            type="number"
            min={1}
            max={365}
            value={draftTtlDays}
            onChange={(e) => setDraftTtlDays(e.target.value)}
            placeholder="TTL days (optional)"
            className={`${UI_INPUT_SM} px-2.5`}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={draftPinned}
              onChange={(e) => setDraftPinned(e.target.checked)}
              className="accent-[var(--jarvis-accent)]"
            />
            <span>Pin memory (keep from eviction)</span>
          </label>

          <div className="flex gap-2">
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className={`${UI_BTN_SECONDARY} min-h-[38px]`}
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={!draftContent.trim()}
              className={`${UI_BTN_PRIMARY} min-h-[38px] px-3.5`}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{editingId ? "Update" : "Save"}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Search & Filter */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-zinc-400 dark:text-zinc-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search memories..."
            className="min-h-[40px] w-full rounded-xl border border-zinc-200 bg-white pl-9 pr-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#171a22] dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) =>
            setCategoryFilter(e.target.value as MemoryCategory | "all")
          }
          className="min-h-[40px] rounded-xl border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#171a22] dark:text-zinc-100"
        >
          <option value="all">All</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      {/* Memory Items */}
      <div className="space-y-2.5">
        {memories.length === 0 ? (
          <div className={`${UI_CARD} p-5 text-center text-xs text-zinc-500 dark:text-zinc-400`}>
            No local memories match your current filter.
          </div>
        ) : (
          memories.map((item) => (
            <div key={item.id} className={`${UI_CARD_COMPACT} space-y-2`}>
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs text-zinc-800 dark:text-zinc-100 leading-relaxed break-words min-w-0">
                  {item.content}
                </p>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={item.pinned ? "Unpin memory" : "Pin memory"}
                    onClick={() => {
                      updateMemory(uid, item.id, { pinned: !item.pinned });
                      reload();
                    }}
                    className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                      item.pinned
                        ? "bg-[var(--jarvis-accent-soft)] text-[var(--jarvis-accent-text)]"
                        : "text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-white/8"
                    }`}
                  >
                    {item.pinned ? (
                      <Pin className="h-3.5 w-3.5" />
                    ) : (
                      <PinOff className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label="Edit memory"
                    onClick={() => {
                      setEditingId(item.id);
                      setDraftContent(item.content);
                      setDraftCategory(item.category);
                      setDraftPinned(item.pinned);
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/8 dark:hover:text-white transition-colors"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Delete memory"
                    onClick={() => {
                      deleteMemory(uid, item.id);
                      reload();
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-rose-600 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/15 transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                <span>
                  {item.category} ·{" "}
                  {item.source === "auto_suggested" ? "explicit cue" : "manual"}
                </span>
                {item.expiresAtMs && (
                  <span>
                    Expires {new Date(item.expiresAtMs).toLocaleDateString()}
                  </span>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Memory Limits & Actions */}
      <div className={`${UI_CARD} space-y-3`}>
        <p className="text-xs font-semibold text-zinc-900 dark:text-white">
          Memory Policy &amp; Bounds
        </p>

        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-zinc-700 dark:text-zinc-300">
            Save explicit &ldquo;remember that...&rdquo; cues automatically
          </span>
          <input
            type="checkbox"
            checked={limits.autoExtractExplicitCues}
            onChange={(e) => {
              saveMemoryLimitsConfig(uid, {
                autoExtractExplicitCues: e.target.checked,
              });
              reload();
            }}
            className="h-4 w-4 accent-[var(--jarvis-accent)]"
          />
        </div>

        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-zinc-700 dark:text-zinc-300">Max stored memories</span>
          <select
            value={limits.maxItems}
            onChange={(e) => {
              saveMemoryLimitsConfig(uid, { maxItems: Number(e.target.value) });
              reload();
            }}
            className="rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-zinc-900 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#0F1115] dark:text-white"
          >
            <option value={50}>50 items</option>
            <option value={100}>100 items</option>
            <option value={200}>200 items</option>
          </select>
        </div>

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              const purged = purgeExpiredMemories(uid);
              setFormFeedback({
                ok: true,
                text: `Purged ${purged} expired memory item(s).`,
              });
              reload();
            }}
            className={`${UI_BTN_SECONDARY} flex-1`}
          >
            Purge Expired
          </button>

          {!confirmClearAll ? (
            <button
              type="button"
              onClick={() => setConfirmClearAll(true)}
              className={`${UI_BTN_DANGER_SOFT} flex-1`}
            >
              Clear All Memory
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                clearMemories(uid);
                setConfirmClearAll(false);
                reload();
              }}
              className="min-h-[40px] flex-1 rounded-xl bg-rose-600 hover:bg-rose-500 px-3 text-xs font-semibold text-white transition-colors"
            >
              Confirm Clear
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

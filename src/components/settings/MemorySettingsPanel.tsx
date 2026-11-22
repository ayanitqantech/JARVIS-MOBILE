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
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-sm font-semibold text-white">
            Local Personal Memory Vault
          </h2>
          <span className="font-mono text-[11px] text-sky-300">{usageLabel}</span>
        </div>
        <p className="text-xs text-slate-400">
          Scoped strictly to your Firebase UID on this device. Only relevant memories are attached to AI prompts; sensitive secrets are automatically rejected.
        </p>
      </div>

      {/* Add / Edit Memory Form */}
      <form
        onSubmit={handleSave}
        className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3"
      >
        <p className="text-xs font-semibold text-white">
          {editingId ? "Edit Memory Entry" : "Add Memory"}
        </p>

        {formFeedback && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs ${
              formFeedback.ok
                ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                : "border-rose-400/30 bg-rose-500/10 text-rose-200"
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
          className="w-full rounded-xl border border-white/15 bg-[#040B18] p-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
        />

        <div className="grid grid-cols-2 gap-2">
          <select
            value={draftCategory}
            onChange={(e) => setDraftCategory(e.target.value as MemoryCategory)}
            className="min-h-[40px] rounded-xl border border-white/15 bg-[#040B18] px-2.5 text-xs text-white"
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
            className="min-h-[40px] rounded-xl border border-white/15 bg-[#040B18] px-2.5 text-xs text-white placeholder:text-slate-500"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={draftPinned}
              onChange={(e) => setDraftPinned(e.target.checked)}
              className="accent-sky-400"
            />
            <span>Pin memory (keep from eviction)</span>
          </label>

          <div className="flex gap-2">
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="min-h-[38px] rounded-xl border border-white/15 px-3 text-xs text-slate-300"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={!draftContent.trim()}
              className="inline-flex min-h-[38px] items-center gap-1 rounded-xl bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 disabled:opacity-45"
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
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search memories..."
            className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[#081326] pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) =>
            setCategoryFilter(e.target.value as MemoryCategory | "all")
          }
          className="min-h-[40px] rounded-xl border border-white/15 bg-[#081326] px-2.5 text-xs text-white"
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
          <div className="rounded-2xl border border-white/10 bg-[#081326] p-5 text-center text-xs text-slate-400">
            No local memories match your current filter.
          </div>
        ) : (
          memories.map((item) => (
            <div
              key={item.id}
              className="rounded-2xl border border-white/10 bg-[#081326] p-3.5 space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs text-slate-100 leading-relaxed break-words">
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
                    className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                      item.pinned
                        ? "bg-sky-500/20 text-sky-300"
                        : "text-slate-400 hover:bg-white/5"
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
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-white/5 hover:text-white"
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
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-rose-300 hover:bg-rose-500/15"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400">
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
      <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3">
        <p className="text-xs font-semibold text-white">Memory Policy &amp; Bounds</p>

        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-slate-300">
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
            className="h-4 w-4 accent-sky-400"
          />
        </div>

        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-slate-300">Max stored memories</span>
          <select
            value={limits.maxItems}
            onChange={(e) => {
              saveMemoryLimitsConfig(uid, { maxItems: Number(e.target.value) });
              reload();
            }}
            className="rounded-lg border border-white/15 bg-[#040B18] px-2.5 py-1.5 text-white"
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
            className="min-h-[40px] flex-1 rounded-xl border border-white/12 bg-white/5 px-3 text-xs font-medium text-slate-200"
          >
            Purge Expired
          </button>

          {!confirmClearAll ? (
            <button
              type="button"
              onClick={() => setConfirmClearAll(true)}
              className="min-h-[40px] flex-1 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 text-xs font-medium text-rose-200"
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
              className="min-h-[40px] flex-1 rounded-xl bg-rose-500 px-3 text-xs font-semibold text-white"
            >
              Confirm Clear
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

import type { ConversationThread } from "../types/jarvis";

export type ConversationDateBucket =
  | "Today"
  | "Yesterday"
  | "Previous 7 Days"
  | "Previous 30 Days"
  | "Older";

export interface ConversationDateGroup {
  label: ConversationDateBucket;
  threads: ConversationThread[];
}

const BUCKET_ORDER: ConversationDateBucket[] = [
  "Today",
  "Yesterday",
  "Previous 7 Days",
  "Previous 30 Days",
  "Older",
];

function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function getConversationDateBucket(
  updatedAtMs: number,
  nowMs: number = Date.now()
): ConversationDateBucket {
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) {
    return "Older";
  }
  const todayStart = startOfLocalDay(nowMs);
  const itemDayStart = startOfLocalDay(updatedAtMs);
  const diffDays = Math.floor((todayStart - itemDayStart) / 86_400_000);

  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays <= 7) return "Previous 7 Days";
  if (diffDays <= 30) return "Previous 30 Days";
  return "Older";
}

export function filterThreadsByQuery(
  threads: ConversationThread[],
  query: string
): ConversationThread[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return threads;
  return threads.filter((t) => t.title.toLowerCase().includes(normalized));
}

export function groupThreadsByDate(
  threads: ConversationThread[],
  nowMs: number = Date.now()
): ConversationDateGroup[] {
  const buckets = new Map<ConversationDateBucket, ConversationThread[]>();
  for (const label of BUCKET_ORDER) {
    buckets.set(label, []);
  }

  const sorted = [...threads].sort(
    (a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0)
  );

  for (const thread of sorted) {
    const label = getConversationDateBucket(thread.updatedAtMs, nowMs);
    buckets.get(label)!.push(thread);
  }

  return BUCKET_ORDER.map((label) => ({
    label,
    threads: buckets.get(label)!,
  })).filter((group) => group.threads.length > 0);
}

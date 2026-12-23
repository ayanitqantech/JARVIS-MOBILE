import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { ConversationThread } from "../src/types/jarvis";
import {
  filterThreadsByQuery,
  getConversationDateBucket,
  groupThreadsByDate,
} from "../src/utils/threadGrouping";

test("getConversationDateBucket classifies local calendar days accurately", () => {
  const now = new Date(2026, 11, 23, 14, 30, 0).getTime(); // Dec 23, 2026 14:30
  const todayMorning = new Date(2026, 11, 23, 8, 0, 0).getTime();
  const yesterdayLate = new Date(2026, 11, 22, 23, 55, 0).getTime();
  const threeDaysAgo = new Date(2026, 11, 20, 12, 0, 0).getTime();
  const sevenDaysAgo = new Date(2026, 11, 16, 12, 0, 0).getTime();
  const twentyDaysAgo = new Date(2026, 11, 3, 12, 0, 0).getTime();
  const fortyDaysAgo = new Date(2026, 10, 13, 12, 0, 0).getTime();

  assert.equal(getConversationDateBucket(todayMorning, now), "Today");
  assert.equal(getConversationDateBucket(yesterdayLate, now), "Yesterday");
  assert.equal(getConversationDateBucket(threeDaysAgo, now), "Previous 7 Days");
  assert.equal(getConversationDateBucket(sevenDaysAgo, now), "Previous 7 Days");
  assert.equal(getConversationDateBucket(twentyDaysAgo, now), "Previous 30 Days");
  assert.equal(getConversationDateBucket(fortyDaysAgo, now), "Older");
  assert.equal(getConversationDateBucket(0, now), "Older");
});

test("groupThreadsByDate groups, sorts newest-first, and omits empty buckets", () => {
  const now = new Date(2026, 11, 23, 15, 0, 0).getTime();
  const threads: ConversationThread[] = [
    { id: "old", title: "Old plan", updatedAtMs: new Date(2026, 9, 1, 9, 0).getTime() },
    { id: "t1", title: "Morning note", updatedAtMs: new Date(2026, 11, 23, 9, 0).getTime() },
    { id: "t2", title: "Afternoon chat", updatedAtMs: new Date(2026, 11, 23, 13, 0).getTime() },
    { id: "y1", title: "Yesterday recap", updatedAtMs: new Date(2026, 11, 22, 18, 0).getTime() },
  ];

  const groups = groupThreadsByDate(threads, now);
  assert.deepEqual(
    groups.map((g) => g.label),
    ["Today", "Yesterday", "Older"]
  );
  assert.deepEqual(
    groups[0].threads.map((t) => t.id),
    ["t2", "t1"]
  );
  assert.deepEqual(
    groups[1].threads.map((t) => t.id),
    ["y1"]
  );
  assert.deepEqual(
    groups[2].threads.map((t) => t.id),
    ["old"]
  );
});

test("filterThreadsByQuery performs trimmed case-insensitive matching", () => {
  const threads: ConversationThread[] = [
    { id: "1", title: "Android Gradle Build Fix", updatedAtMs: 1 },
    { id: "2", title: "Vacation Itinerary", updatedAtMs: 2 },
    { id: "3", title: "TypeScript Routing Audit", updatedAtMs: 3 },
  ];

  assert.equal(filterThreadsByQuery(threads, "").length, 3);
  assert.equal(filterThreadsByQuery(threads, "   ").length, 3);
  assert.deepEqual(
    filterThreadsByQuery(threads, "  gradle ").map((t) => t.id),
    ["1"]
  );
  assert.deepEqual(filterThreadsByQuery(threads, "nonexistent"), []);
});

test("ChatGPT-style sidebar, account menu, and responsive shell contracts hold", () => {
  const root = process.cwd();
  const drawer = fs.readFileSync(
    path.join(root, "src/components/MobileDrawer.tsx"),
    "utf8"
  );
  const app = fs.readFileSync(path.join(root, "src/App.tsx"), "utf8");
  const chat = fs.readFileSync(
    path.join(root, "src/components/ChatWorkspace.tsx"),
    "utf8"
  );

  // Sidebar structure & features
  assert.match(drawer, /groupThreadsByDate/);
  assert.match(drawer, /filterThreadsByQuery/);
  assert.match(drawer, /Search chats/);
  assert.match(drawer, /New chat/);
  assert.match(drawer, /document\.body\.style\.overflow = "hidden"/);
  assert.match(drawer, /aria-label="Account menu"/);
  assert.match(drawer, /Rename/);
  assert.match(drawer, /Delete this chat\?/);
  assert.match(drawer, /cancelEditRef/);
  assert.match(drawer, /Settings/);
  assert.match(drawer, /Log out/);
  assert.match(drawer, /About \{APP_NAME\}/);
  // Theme selector must live inside the Account Menu popover, not permanently rendered in sidebar footer
  const accountMenuIdx = drawer.indexOf('aria-label="Account menu"');
  const themeIdx = drawer.indexOf('mode: "system"');
  assert.ok(accountMenuIdx > 0 && themeIdx > accountMenuIdx, "Theme selector must be inside Account Menu popover");
  // No thick left accent stripes or oversized account panel
  assert.doesNotMatch(drawer, /border-l-[24]/);

  // Responsive app shell (no 430px clamp on authenticated shell)
  assert.doesNotMatch(app, /max-w-\[430px\]/);
  assert.match(app, /handleRenameThread/);
  assert.match(app, /desktopSidebarOpen/);
  assert.match(app, /forceOverlay=\{isNativeMobile\}/);

  // ChatWorkspace responsive layout & preserved gateway model selection
  assert.match(chat, /max-w-3xl/);
  assert.match(chat, /sm:grid-cols-2/);
  assert.match(chat, /activeThreadTitle/);
  assert.match(chat, /PanelLeft/);
  assert.match(chat, /overrideInstanceId && isOverrideGateway && overrideModels\.length > 0/);
  assert.doesNotMatch(chat, /border-l-[24]/);
});

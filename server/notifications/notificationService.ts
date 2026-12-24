import crypto from "node:crypto";
import type {
  AdminNotificationDispatchRequest,
  NotificationCategory,
  NotificationHistoryItem,
  RegisteredDeviceToken,
  UserNotificationPreferences,
} from "../../src/types/platformMilestones";
import { CentralConfigStore, isSafeActionLink, sharedCentralConfigStore } from "../config/configStore";
import type { NotificationRepository } from "../storage/repositories";

export const ALL_NOTIFICATION_CATEGORIES: NotificationCategory[] = [
  "announcements",
  "app_updates",
  "quota_alerts",
  "reward_alerts",
  "system_alerts",
];

export interface PushDispatchAdapter {
  readonly name: string;
  readonly isConfigured: boolean;
  sendToTokens(params: {
    tokens: string[];
    title: string;
    body: string;
    category: NotificationCategory;
    deepLink?: string;
    metadata?: Record<string, string>;
  }): Promise<{ deliveredCount: number; failedTokens: string[]; unconfigured?: boolean }>;
}

/**
 * Safe default FCM HTTP v1 contract adapter.
 * Never fabricates delivery success when FCM service-account credentials are absent.
 */
export const unconfiguredFcmAdapter: PushDispatchAdapter = {
  name: "fcm_v1_contract",
  isConfigured: false,
  async sendToTokens() {
    return { deliveredCount: 0, failedTokens: [], unconfigured: true };
  },
};

function defaultCategoryPrefs(): Record<NotificationCategory, boolean> {
  return {
    announcements: true,
    app_updates: true,
    quota_alerts: true,
    reward_alerts: true,
    system_alerts: true,
  };
}

function isCategoryGloballyEnabled(
  cfgStore: CentralConfigStore,
  category: NotificationCategory
): boolean {
  const c = cfgStore.getConfig().notifications.categories;
  switch (category) {
    case "announcements":
      return c.announcements;
    case "app_updates":
      return c.appUpdates;
    case "quota_alerts":
      return c.quotaAlerts;
    case "reward_alerts":
      return c.rewardAlerts;
    case "system_alerts":
      return c.systemAlerts;
  }
}

export function maskPushToken(token: string): string {
  if (token.length <= 10) return "***";
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}

const FORBIDDEN_META_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function sanitizeNotificationMetadata(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 16) break;
    if (FORBIDDEN_META_KEYS.has(k) || !/^[A-Za-z0-9._-]{1,48}$/.test(k)) continue;
    if (typeof v !== "string") continue;
    out[k] = v.trim().slice(0, 256);
    count += 1;
  }
  return count > 0 ? out : undefined;
}

/**
 * Milestone 6 — Notification Infrastructure Service.
 * Manages multi-device token registration/refresh/cleanup, user category preferences,
 * notification history, strict deep-link validation, and backend dispatch contracts
 * for future Milestone 8 Central Admin integration (no Admin UI built here).
 */
export class NotificationInfrastructureService {
  private readonly devicesByUid = new Map<string, Map<string, RegisteredDeviceToken>>();
  private readonly prefsByUid = new Map<string, UserNotificationPreferences>();
  private readonly historyByUid = new Map<string, NotificationHistoryItem[]>();
  private readonly configStore: CentralConfigStore;
  private readonly notificationRepo?: NotificationRepository;
  private dispatchAdapter: PushDispatchAdapter;

  constructor(options?: {
    configStore?: CentralConfigStore;
    dispatchAdapter?: PushDispatchAdapter;
    notificationRepo?: NotificationRepository;
  }) {
    this.configStore = options?.configStore || sharedCentralConfigStore;
    this.dispatchAdapter = options?.dispatchAdapter || unconfiguredFcmAdapter;
    this.notificationRepo = options?.notificationRepo;
  }

  get isFcmConfigured(): boolean {
    return this.dispatchAdapter.isConfigured;
  }

  registerDeviceToken(params: {
    uid: string;
    deviceId: string;
    token: string;
    platform: "android" | "ios" | "web";
    appVersion?: string;
    nowMs?: number;
  }): { ok: true; device: RegisteredDeviceToken } | { ok: false; statusCode: number; error: string } {
    if (
      typeof params.uid !== "string" ||
      !params.uid.trim() ||
      typeof params.deviceId !== "string" ||
      typeof params.token !== "string"
    ) {
      return { ok: false, statusCode: 400, error: "Valid uid, deviceId, and token strings are required." };
    }
    const cleanDeviceId = params.deviceId.trim().replace(/[^A-Za-z0-9._:-]/g, "");
    const cleanToken = params.token.trim();
    if (!cleanDeviceId || cleanDeviceId.length > 120) {
      return { ok: false, statusCode: 400, error: "Valid deviceId is required." };
    }
    if (!cleanToken || cleanToken.length < 16 || cleanToken.length > 4096) {
      return { ok: false, statusCode: 400, error: "Valid push token is required." };
    }

    const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
    const maxDevices = this.configStore.getConfig().notifications.maxDevicesPerUser;
    let map = this.devicesByUid.get(params.uid);
    if (!map) {
      map = new Map();
      this.devicesByUid.set(params.uid, map);
    }

    const existing = map.get(cleanDeviceId);
    if (!existing && map.size >= maxDevices) {
      // Evict oldest inactive or oldest device to keep bounded multi-device storage.
      const sorted = Array.from(map.values()).sort(
        (a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt)
      );
      if (sorted[0]) {
        map.delete(sorted[0].deviceId);
      }
    }

    const record: RegisteredDeviceToken = {
      deviceId: cleanDeviceId,
      uid: params.uid,
      token: cleanToken,
      platform: params.platform,
      ...(params.appVersion ? { appVersion: params.appVersion.trim().slice(0, 32) } : {}),
      registeredAt: existing?.registeredAt || nowIso,
      updatedAt: nowIso,
      active: true,
    };
    map.set(cleanDeviceId, record);
    return { ok: true, device: { ...record } };
  }

  removeDeviceToken(uid: string, deviceId: string): boolean {
    if (typeof deviceId !== "string" || !deviceId.trim()) return false;
    const map = this.devicesByUid.get(uid);
    if (!map) return false;
    return map.delete(deviceId.trim());
  }

  listUserDevices(uid: string): RegisteredDeviceToken[] {
    const map = this.devicesByUid.get(uid);
    if (!map) return [];
    return Array.from(map.values()).map((d) => ({
      ...d,
      // Mask full token in list read views
      token: maskPushToken(d.token),
    }));
  }

  getPreferences(uid: string): UserNotificationPreferences {
    const existing = this.prefsByUid.get(uid);
    if (existing) {
      return {
        uid: existing.uid,
        categories: { ...existing.categories },
        updatedAt: existing.updatedAt,
      };
    }
    return {
      uid,
      categories: defaultCategoryPrefs(),
      updatedAt: new Date().toISOString(),
    };
  }

  updatePreferences(
    uid: string,
    categoriesPatch: Partial<Record<NotificationCategory, boolean>>,
    nowMs = Date.now()
  ): UserNotificationPreferences {
    const current = this.getPreferences(uid);
    if (categoriesPatch && typeof categoriesPatch === "object" && !Array.isArray(categoriesPatch)) {
      for (const cat of ALL_NOTIFICATION_CATEGORIES) {
        if (
          Object.prototype.hasOwnProperty.call(categoriesPatch, cat) &&
          typeof categoriesPatch[cat] === "boolean"
        ) {
          current.categories[cat] = categoriesPatch[cat]!;
        }
      }
    }
    current.updatedAt = new Date(nowMs).toISOString();
    this.prefsByUid.set(uid, current);
    return this.getPreferences(uid);
  }

  private pushHistory(item: NotificationHistoryItem): void {
    const limit = this.configStore.getConfig().notifications.historyRetentionCount;
    const list = this.historyByUid.get(item.uid) || [];
    list.unshift(item);
    if (list.length > limit) list.length = limit;
    this.historyByUid.set(item.uid, list);
  }

  getHistory(uid: string, limit = 50): NotificationHistoryItem[] {
    const list = this.historyByUid.get(uid) || [];
    return list.slice(0, Math.max(1, Math.min(200, Math.floor(limit)))).map((i) => ({ ...i }));
  }

  markRead(uid: string, notificationId: string): boolean {
    if (typeof notificationId !== "string" || !notificationId.trim()) return false;
    const list = this.historyByUid.get(uid);
    if (!list) return false;
    const found = list.find((n) => n.notificationId === notificationId);
    if (!found) return false;
    found.read = true;
    return true;
  }

  async registerDeviceTokenAsync(params: {
    uid: string;
    deviceId: string;
    token: string;
    platform: "android" | "ios" | "web";
    appVersion?: string;
    nowMs?: number;
  }): Promise<
    { ok: true; device: RegisteredDeviceToken } | { ok: false; statusCode: number; error: string }
  > {
    if (!this.notificationRepo) {
      return this.registerDeviceToken(params);
    }
    if (
      typeof params.uid !== "string" ||
      !params.uid.trim() ||
      typeof params.deviceId !== "string" ||
      typeof params.token !== "string"
    ) {
      return { ok: false, statusCode: 400, error: "Valid uid, deviceId, and token strings are required." };
    }
    const cleanDeviceId = params.deviceId.trim().replace(/[^A-Za-z0-9._:-]/g, "");
    const cleanToken = params.token.trim();
    if (!cleanDeviceId || cleanDeviceId.length > 120) {
      return { ok: false, statusCode: 400, error: "Valid deviceId is required." };
    }
    if (!cleanToken || cleanToken.length < 16 || cleanToken.length > 4096) {
      return { ok: false, statusCode: 400, error: "Valid push token is required." };
    }
    const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
    const maxDevices = this.configStore.getConfig().notifications.maxDevicesPerUser;
    const saved = await this.notificationRepo.upsertDevice(
      {
        deviceId: cleanDeviceId,
        uid: params.uid,
        token: cleanToken,
        platform: params.platform,
        ...(params.appVersion ? { appVersion: params.appVersion.trim().slice(0, 32) } : {}),
        registeredAt: nowIso,
        updatedAt: nowIso,
        active: true,
      },
      maxDevices
    );
    return { ok: true, device: { ...saved } };
  }

  async removeDeviceTokenAsync(uid: string, deviceId: string): Promise<boolean> {
    if (!this.notificationRepo) {
      return this.removeDeviceToken(uid, deviceId);
    }
    if (typeof deviceId !== "string" || !deviceId.trim()) return false;
    return this.notificationRepo.removeDevice(uid, deviceId.trim());
  }

  async listUserDevicesAsync(uid: string): Promise<RegisteredDeviceToken[]> {
    if (!this.notificationRepo) {
      return this.listUserDevices(uid);
    }
    const devices = await this.notificationRepo.listUserDevices(uid);
    return devices.map((d) => ({
      ...d,
      token: maskPushToken(d.token),
    }));
  }

  async getPreferencesAsync(uid: string): Promise<UserNotificationPreferences> {
    if (!this.notificationRepo) {
      return this.getPreferences(uid);
    }
    const existing = await this.notificationRepo.getPreferences(uid);
    if (existing) {
      return {
        uid: existing.uid,
        categories: { ...defaultCategoryPrefs(), ...existing.categories },
        updatedAt: existing.updatedAt,
      };
    }
    return {
      uid,
      categories: defaultCategoryPrefs(),
      updatedAt: new Date().toISOString(),
    };
  }

  async updatePreferencesAsync(
    uid: string,
    categoriesPatch: Partial<Record<NotificationCategory, boolean>>,
    nowMs = Date.now()
  ): Promise<UserNotificationPreferences> {
    if (!this.notificationRepo) {
      return this.updatePreferences(uid, categoriesPatch, nowMs);
    }
    const current = await this.getPreferencesAsync(uid);
    if (categoriesPatch && typeof categoriesPatch === "object" && !Array.isArray(categoriesPatch)) {
      for (const cat of ALL_NOTIFICATION_CATEGORIES) {
        if (
          Object.prototype.hasOwnProperty.call(categoriesPatch, cat) &&
          typeof categoriesPatch[cat] === "boolean"
        ) {
          current.categories[cat] = categoriesPatch[cat]!;
        }
      }
    }
    current.updatedAt = new Date(nowMs).toISOString();
    return this.notificationRepo.savePreferences(current);
  }

  async getHistoryAsync(uid: string, limit = 50): Promise<NotificationHistoryItem[]> {
    if (!this.notificationRepo) {
      return this.getHistory(uid, limit);
    }
    const bounded = Math.max(1, Math.min(200, Math.floor(limit)));
    return this.notificationRepo.getHistory(uid, bounded);
  }

  async markReadAsync(uid: string, notificationId: string): Promise<boolean> {
    if (!this.notificationRepo) {
      return this.markRead(uid, notificationId);
    }
    if (typeof notificationId !== "string" || !notificationId.trim()) return false;
    return this.notificationRepo.markRead(uid, notificationId.trim());
  }

  private async cleanupInvalidTokensForUserAsync(
    uid: string,
    failedTokens: string[]
  ): Promise<number> {
    if (!this.notificationRepo) {
      return this.cleanupInvalidTokensForUser(uid, failedTokens);
    }
    if (failedTokens.length === 0) return 0;
    return this.notificationRepo.cleanupInvalidTokensForUser(uid, failedTokens);
  }

  private cleanupInvalidTokensForUser(uid: string, failedTokens: string[]): number {
    if (failedTokens.length === 0) return 0;
    const failedSet = new Set(failedTokens);
    const map = this.devicesByUid.get(uid);
    if (!map) return 0;
    let removed = 0;
    for (const [id, rec] of map.entries()) {
      if (failedSet.has(rec.token)) {
        map.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  async dispatch(
    req: AdminNotificationDispatchRequest,
    nowMs = Date.now()
  ): Promise<{
    ok: boolean;
    deliveredUsers: number;
    queuedUnconfiguredUsers: number;
    skippedUsers: number;
    cleanedInvalidTokens: number;
    fcmConfigured: boolean;
    error?: string;
  }> {
    const cfg = this.configStore.getConfig();
    if (!cfg.featureFlags.notificationsEnabled || !cfg.notifications.enabled) {
      return {
        ok: false,
        deliveredUsers: 0,
        queuedUnconfiguredUsers: 0,
        skippedUsers: 0,
        cleanedInvalidTokens: 0,
        fcmConfigured: this.dispatchAdapter.isConfigured,
        error: "Notifications are currently disabled by central configuration.",
      };
    }

    if (!isCategoryGloballyEnabled(this.configStore, req.category)) {
      return {
        ok: false,
        deliveredUsers: 0,
        queuedUnconfiguredUsers: 0,
        skippedUsers: 0,
        cleanedInvalidTokens: 0,
        fcmConfigured: this.dispatchAdapter.isConfigured,
        error: `Notification category "${req.category}" is disabled globally.`,
      };
    }

    const title = typeof req.title === "string" ? req.title.trim().slice(0, 120) : "";
    const body = typeof req.body === "string" ? req.body.trim().slice(0, 500) : "";
    if (!title || !body) {
      return {
        ok: false,
        deliveredUsers: 0,
        queuedUnconfiguredUsers: 0,
        skippedUsers: 0,
        cleanedInvalidTokens: 0,
        fcmConfigured: this.dispatchAdapter.isConfigured,
        error: "Notification title and body are required.",
      };
    }

    if (req.target.mode === "user") {
      if (
        typeof req.target.uid !== "string" ||
        !req.target.uid.trim() ||
        req.target.uid.length > 128 ||
        /\s/.test(req.target.uid)
      ) {
        return {
          ok: false,
          deliveredUsers: 0,
          queuedUnconfiguredUsers: 0,
          skippedUsers: 0,
          cleanedInvalidTokens: 0,
          fcmConfigured: this.dispatchAdapter.isConfigured,
          error: "A valid target uid is required for user-targeted notifications.",
        };
      }
    }

    const safeMetadata = sanitizeNotificationMetadata(req.metadata);
    const safeDeepLink = isSafeActionLink(req.deepLink);
    if (req.deepLink && !safeDeepLink) {
      return {
        ok: false,
        deliveredUsers: 0,
        queuedUnconfiguredUsers: 0,
        skippedUsers: 0,
        cleanedInvalidTokens: 0,
        fcmConfigured: this.dispatchAdapter.isConfigured,
        error: "Deep link must use jarvis:// or https:// protocol.",
      };
    }

    const targetUids =
      req.target.mode === "user"
        ? [req.target.uid.trim()]
        : this.notificationRepo
          ? await this.notificationRepo.listBroadcastTargetUids(500)
          : Array.from(this.devicesByUid.keys());

    const retentionLimit = cfg.notifications.historyRetentionCount;
    let deliveredUsers = 0;
    let queuedUnconfiguredUsers = 0;
    let skippedUsers = 0;
    let cleanedInvalidTokens = 0;

    for (const uid of targetUids) {
      const prefs = await this.getPreferencesAsync(uid);
      if (!prefs.categories[req.category]) {
        skippedUsers += 1;
        const skippedItem: NotificationHistoryItem = {
          notificationId: `ntf_${crypto.randomBytes(8).toString("hex")}`,
          uid,
          category: req.category,
          title,
          body,
          ...(safeDeepLink ? { deepLink: safeDeepLink } : {}),
          deliveryStatus: "skipped_preferences",
          createdAt: new Date(nowMs).toISOString(),
          read: false,
          ...(safeMetadata ? { metadata: { ...safeMetadata } } : {}),
        };
        if (this.notificationRepo) {
          await this.notificationRepo.appendHistory(skippedItem, retentionLimit);
        } else {
          this.pushHistory(skippedItem);
        }
        continue;
      }

      const rawDevices = this.notificationRepo
        ? await this.notificationRepo.listUserDevices(uid)
        : Array.from(this.devicesByUid.get(uid)?.values() || []);
      const tokens = rawDevices.filter((d) => d.active).map((d) => d.token);

      const sendResult = await this.dispatchAdapter.sendToTokens({
        tokens,
        title,
        body,
        category: req.category,
        deepLink: safeDeepLink,
        metadata: safeMetadata ? { ...safeMetadata } : undefined,
      });

      cleanedInvalidTokens += await this.cleanupInvalidTokensForUserAsync(
        uid,
        sendResult.failedTokens
      );

      const deliveryStatus: NotificationHistoryItem["deliveryStatus"] = sendResult.unconfigured
        ? "queued_unconfigured"
        : sendResult.deliveredCount > 0
          ? "delivered"
          : tokens.length === 0
            ? "queued_unconfigured"
            : "failed";

      if (deliveryStatus === "delivered") deliveredUsers += 1;
      if (deliveryStatus === "queued_unconfigured") queuedUnconfiguredUsers += 1;

      const historyItem: NotificationHistoryItem = {
        notificationId: `ntf_${crypto.randomBytes(8).toString("hex")}`,
        uid,
        category: req.category,
        title,
        body,
        ...(safeDeepLink ? { deepLink: safeDeepLink } : {}),
        deliveryStatus,
        createdAt: new Date(nowMs).toISOString(),
        read: false,
        ...(safeMetadata ? { metadata: { ...safeMetadata } } : {}),
      };
      if (this.notificationRepo) {
        await this.notificationRepo.appendHistory(historyItem, retentionLimit);
      } else {
        this.pushHistory(historyItem);
      }
    }

    return {
      ok: true,
      deliveredUsers,
      queuedUnconfiguredUsers,
      skippedUsers,
      cleanedInvalidTokens,
      fcmConfigured: this.dispatchAdapter.isConfigured,
    };
  }

  resetForTests(): void {
    this.devicesByUid.clear();
    this.prefsByUid.clear();
    this.historyByUid.clear();
  }
}

export const sharedNotificationService = new NotificationInfrastructureService();

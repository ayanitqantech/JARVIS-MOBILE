import type {
  NotificationCategory,
  NotificationHistoryItem,
  RegisteredDeviceToken,
  UserNotificationPreferences,
} from "../../types/platformMilestones";
import { apiFetch } from "../apiClient";

export function isAllowedNotificationDeepLink(raw?: string): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (/^jarvis:\/\/[a-z0-9/_-]{1,120}$/i.test(trimmed)) return true;
  try {
    return new URL(trimmed).protocol === "https:";
  } catch {
    return false;
  }
}

export async function registerNotificationDevice(params: {
  deviceId: string;
  token: string;
  platform: "android" | "ios" | "web";
  appVersion?: string;
}): Promise<RegisteredDeviceToken | null> {
  const res = await apiFetch("/api/notifications/devices", {
    method: "POST",
    body: JSON.stringify(params),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { device?: RegisteredDeviceToken };
  return data.device || null;
}

export async function unregisterNotificationDevice(deviceId: string): Promise<boolean> {
  const res = await apiFetch(
    `/api/notifications/devices/${encodeURIComponent(deviceId)}`,
    { method: "DELETE" }
  );
  return res.ok;
}

export async function fetchNotificationPreferences(): Promise<UserNotificationPreferences | null> {
  const res = await apiFetch("/api/notifications/preferences", { method: "GET" });
  if (!res.ok) return null;
  return (await res.json()) as UserNotificationPreferences;
}

export async function updateNotificationPreferences(
  categories: Partial<Record<NotificationCategory, boolean>>
): Promise<UserNotificationPreferences | null> {
  const res = await apiFetch("/api/notifications/preferences", {
    method: "PUT",
    body: JSON.stringify({ categories }),
  });
  if (!res.ok) return null;
  return (await res.json()) as UserNotificationPreferences;
}

export async function fetchNotificationHistory(limit = 50): Promise<NotificationHistoryItem[]> {
  const res = await apiFetch(
    `/api/notifications/history?limit=${encodeURIComponent(String(limit))}`,
    { method: "GET" }
  );
  if (!res.ok) return [];
  const data = (await res.json()) as { history?: NotificationHistoryItem[] };
  return Array.isArray(data.history) ? data.history : [];
}

export async function markNotificationRead(notificationId: string): Promise<boolean> {
  const res = await apiFetch(
    `/api/notifications/history/${encodeURIComponent(notificationId)}/read`,
    { method: "POST" }
  );
  return res.ok;
}

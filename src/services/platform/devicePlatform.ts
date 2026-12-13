import { Capacitor } from "@capacitor/core";

export type NativeMobilePlatform = "android" | "ios" | "web";

export function getNativePlatform(): NativeMobilePlatform {
  try {
    if (!Capacitor.isNativePlatform()) {
      return "web";
    }
    const platform = Capacitor.getPlatform();
    if (platform === "ios") return "ios";
    if (platform === "android") return "android";
    return "web";
  } catch {
    return "web";
  }
}

export function isNativeAndroid(): boolean {
  return getNativePlatform() === "android";
}

export function isNativeIos(): boolean {
  return getNativePlatform() === "ios";
}

export function isNativeMobile(): boolean {
  const p = getNativePlatform();
  return p === "android" || p === "ios";
}

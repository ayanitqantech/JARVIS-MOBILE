import { Capacitor } from "@capacitor/core";

function normalizeBaseUrl(raw: string | undefined): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/\/+$/, "");
}

function isLocalhostUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "10.0.2.2"
    );
  } catch {
    return false;
  }
}

export function getApiBaseUrl(): string {
  return normalizeBaseUrl(import.meta.env.VITE_API_BASE_URL);
}

export function getSafeApiOriginLabel(): string {
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) {
    return typeof window !== "undefined" ? window.location.origin : "same-origin";
  }
  try {
    return new URL(baseUrl).origin;
  } catch {
    return baseUrl;
  }
}

export function resolveApiUrl(apiPath: string): string {
  const normalizedPath = apiPath.startsWith("/") ? apiPath : `/${apiPath}`;
  const baseUrl = getApiBaseUrl();

  if (Capacitor.isNativePlatform()) {
    if (!baseUrl) {
      throw new Error(
        "Backend HTTPS URL (VITE_API_BASE_URL) is not configured for the Android build."
      );
    }
    if (!baseUrl.startsWith("https://") || isLocalhostUrl(baseUrl)) {
      throw new Error(
        "Android production builds require a public HTTPS backend URL (not localhost or HTTP)."
      );
    }
    return `${baseUrl}${normalizedPath}`;
  }

  if (baseUrl && baseUrl.startsWith("https://")) {
    return `${baseUrl}${normalizedPath}`;
  }

  return normalizedPath;
}

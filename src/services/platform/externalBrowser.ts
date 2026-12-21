import { isNativeAndroid, isNativeIos } from "./devicePlatform";

const ALLOWED_LOCAL_DEV_HOSTS = new Set(["localhost", "127.0.0.1"]);

export function validateExternalNavigationUrl(
  rawUrl: string,
  options?: { allowLocalhost?: boolean }
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("URL is empty.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid URL starting with https://");
  }

  if (parsed.username || parsed.password) {
    throw new Error("Credentials are not allowed inside external URLs.");
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHttp =
    Boolean(options?.allowLocalhost) &&
    parsed.protocol === "http:" &&
    ALLOWED_LOCAL_DEV_HOSTS.has(host);

  if (parsed.protocol !== "https:" && !isLocalHttp) {
    throw new Error("External key pages must use HTTPS.");
  }

  return parsed.toString();
}

/**
 * Opens an external URL in the system browser (safe across Android WebView,
 * iOS WKWebView, and desktop browsers). Uses noopener/noreferrer.
 */
export function openExternalUrl(
  rawUrl: string,
  options?: { allowLocalhost?: boolean }
): { ok: boolean; url?: string; error?: string } {
  try {
    const safeUrl = validateExternalNavigationUrl(rawUrl, options);

    if (typeof window !== "undefined" && typeof document !== "undefined") {
      // Anchor click with target="_blank" handles Android WebView / iOS WKWebView
      // external intent routing reliably without popup-blocker issues.
      if (isNativeAndroid() || isNativeIos()) {
        const anchor = document.createElement("a");
        anchor.href = safeUrl;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
      } else {
        const opened = window.open(safeUrl, "_blank", "noopener,noreferrer");
        if (!opened) {
          const anchor = document.createElement("a");
          anchor.href = safeUrl;
          anchor.target = "_blank";
          anchor.rel = "noopener noreferrer";
          document.body.appendChild(anchor);
          anchor.click();
          document.body.removeChild(anchor);
        }
      }
    }

    return { ok: true, url: safeUrl };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Unable to open external link safely.",
    };
  }
}

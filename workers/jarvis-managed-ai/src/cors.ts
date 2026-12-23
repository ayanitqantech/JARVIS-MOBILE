const DEFAULT_ALLOWED_ORIGINS = [
  // Android Capacitor (androidScheme: "https")
  "https://localhost",
  // iOS Capacitor (ios.scheme: "App")
  "app://localhost",
  "capacitor://localhost",
  // Local development web origins
  "http://localhost",
  "http://localhost:3000",
  "https://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  // Firebase Hosting origins for project gen-lang-client-0699154599
  "https://gen-lang-client-0699154599.web.app",
  "https://gen-lang-client-0699154599.firebaseapp.com",
  // Google AI Studio Dev and Preview origins for this app
  "https://ais-dev-j7i5h5typgflodu3u7rth3-531603639687.asia-east1.run.app",
  "https://ais-pre-j7i5h5typgflodu3u7rth3-531603639687.asia-east1.run.app",
] as const;

const EXPOSED_HEADERS = [
  "Retry-After",
  "x-ratelimit-limit-requests",
  "x-ratelimit-limit-tokens",
  "x-ratelimit-remaining-requests",
  "x-ratelimit-remaining-tokens",
  "x-ratelimit-reset-requests",
  "x-ratelimit-reset-tokens",
].join(", ");

function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Support custom Capacitor schemes like app://localhost that URL.origin may stringify as "null"
  const customSchemeMatch = trimmed.match(/^(app|capacitor):\/\/([a-z0-9.-]+(?::\d+)?)\/?$/i);
  if (customSchemeMatch) {
    return `${customSchemeMatch[1].toLowerCase()}://${customSchemeMatch[2].toLowerCase()}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (parsed.origin === "null") return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function buildAllowedOrigins(extraCsv?: string): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  if (extraCsv) {
    for (const part of extraCsv.split(",")) {
      const normalized = normalizeOrigin(part);
      if (normalized) {
        allowed.add(normalized);
      }
    }
  }
  return allowed;
}

export function resolveCorsOrigin(
  request: Request,
  extraCsv?: string
): { origin: string | null; allowed: boolean } {
  const rawOrigin = request.headers.get("Origin");
  if (!rawOrigin) {
    return { origin: null, allowed: true };
  }
  const normalized = normalizeOrigin(rawOrigin);
  if (!normalized) {
    return { origin: rawOrigin, allowed: false };
  }
  const allowlist = buildAllowedOrigins(extraCsv);
  return {
    origin: normalized,
    allowed: allowlist.has(normalized),
  };
}

export function applyCorsHeaders(
  headers: Headers,
  cors: { origin: string | null; allowed: boolean }
): Headers {
  if (cors.origin && cors.allowed) {
    headers.set("Access-Control-Allow-Origin", cors.origin);
    headers.set("Vary", "Origin");
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    headers.set("Access-Control-Expose-Headers", EXPOSED_HEADERS);
    headers.set("Access-Control-Max-Age", "86400");
  }
  return headers;
}

export function handleCorsPreflight(
  request: Request,
  extraCsv?: string
): Response {
  const cors = resolveCorsOrigin(request, extraCsv);
  if (cors.origin && !cors.allowed) {
    return new Response(
      JSON.stringify({ error: "Origin not allowed.", errorType: "auth" }),
      {
        status: 403,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      }
    );
  }
  const headers = applyCorsHeaders(new Headers(), cors);
  return new Response(null, { status: 204, headers });
}

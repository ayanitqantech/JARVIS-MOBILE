const GOOGLE_SECURE_TOKEN_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const CLOCK_SKEW_SECONDS = 30;
const DEFAULT_JWKS_TTL_MS = 60 * 60 * 1_000;
const MIN_JWKS_TTL_MS = 5 * 60 * 1_000;

interface CachedJwks {
  keys: Map<string, CryptoKey>;
  expiresAtMs: number;
}

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAnonymous: boolean;
  signInProvider: string;
}

export class FirebaseAuthError extends Error {
  readonly status: 401 | 403;

  constructor(message: string, status: 401 | 403 = 401) {
    super(message);
    this.name = "FirebaseAuthError";
    this.status = status;
  }
}

let jwksCache: CachedJwks | null = null;

export function resetJwksCacheForTests(): void {
  jwksCache = null;
}

function base64UrlDecodeToBytes(input: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) {
    throw new FirebaseAuthError("Invalid authentication token.", 401);
  }
  const padded = input + "=".repeat((4 - (input.length % 4)) % 4);
  const base64 = padded.replace(/-/g, "+").replace(/_/g, "/");
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new FirebaseAuthError("Invalid authentication token.", 401);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJwtJsonSegment(segment: string): Record<string, unknown> {
  try {
    const bytes = base64UrlDecodeToBytes(segment);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid JWT JSON");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new FirebaseAuthError("Invalid authentication token.", 401);
  }
}

function parseCacheMaxAgeMs(cacheControlHeader: string | null): number {
  if (!cacheControlHeader) return DEFAULT_JWKS_TTL_MS;
  const match = cacheControlHeader.match(/max-age=(\d+)/i);
  if (!match) return DEFAULT_JWKS_TTL_MS;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return MIN_JWKS_TTL_MS;
  }
  return Math.max(MIN_JWKS_TTL_MS, Math.min(seconds * 1_000, 6 * 60 * 60 * 1_000));
}

async function fetchGooglePublicKeys(
  fetcher: typeof fetch,
  nowMs: number
): Promise<Map<string, CryptoKey>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetcher(GOOGLE_SECURE_TOKEN_JWKS_URL, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`JWKS HTTP ${res.status}`);
    }
    const payload = (await res.json()) as { keys?: JsonWebKey[] };
    const list = Array.isArray(payload?.keys) ? payload.keys : [];
    const imported = new Map<string, CryptoKey>();

    for (const jwk of list) {
      const kid = typeof (jwk as { kid?: unknown }).kid === "string"
        ? (jwk as { kid: string }).kid
        : "";
      if (!kid || jwk.kty !== "RSA") continue;
      try {
        const key = await crypto.subtle.importKey(
          "jwk",
          jwk,
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"]
        );
        imported.set(kid, key);
      } catch {
        // Ignore malformed individual key entries
      }
    }

    if (imported.size === 0) {
      throw new Error("No valid RSA public keys found in JWKS");
    }

    jwksCache = {
      keys: imported,
      expiresAtMs: nowMs + parseCacheMaxAgeMs(res.headers.get("cache-control")),
    };
    return imported;
  } finally {
    clearTimeout(timer);
  }
}

async function getSigningKey(params: {
  kid: string;
  fetcher: typeof fetch;
  nowMs: number;
}): Promise<CryptoKey | null> {
  const { kid, fetcher, nowMs } = params;
  if (jwksCache && jwksCache.expiresAtMs > nowMs) {
    const cached = jwksCache.keys.get(kid);
    if (cached) return cached;
    // Key rotation: refresh once when an unknown kid appears
  }
  const fresh = await fetchGooglePublicKeys(fetcher, nowMs);
  return fresh.get(kid) || null;
}

export async function verifyFirebaseIdToken(params: {
  token: string;
  projectId: string;
  allowAnonymous: boolean;
  fetcher?: typeof fetch;
  nowMs?: number;
}): Promise<VerifiedFirebaseToken> {
  const {
    token,
    projectId,
    allowAnonymous,
    fetcher = fetch,
    nowMs = Date.now(),
  } = params;

  const trimmed = (token || "").trim();
  if (!trimmed) {
    throw new FirebaseAuthError("Authentication required. Please sign in to use JARVIS.", 401);
  }
  if (!projectId.trim()) {
    throw new FirebaseAuthError("Authentication verifier is misconfigured.", 401);
  }

  const parts = trimmed.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new FirebaseAuthError("Invalid authentication token.", 401);
  }

  const header = decodeJwtJsonSegment(parts[0]);
  if (header.alg !== "RS256") {
    throw new FirebaseAuthError("Unsupported authentication token algorithm.", 401);
  }
  const kid = typeof header.kid === "string" ? header.kid.trim() : "";
  if (!kid) {
    throw new FirebaseAuthError("Invalid authentication token header.", 401);
  }

  const claims = decodeJwtJsonSegment(parts[1]);
  const nowSec = Math.floor(nowMs / 1_000);
  const expectedIssuer = `https://securetoken.google.com/${projectId.trim()}`;

  if (claims.iss !== expectedIssuer) {
    throw new FirebaseAuthError("Invalid authentication token issuer.", 401);
  }
  if (claims.aud !== projectId.trim()) {
    throw new FirebaseAuthError("Invalid authentication token audience.", 401);
  }

  const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (!sub || sub.length > 128) {
    throw new FirebaseAuthError("Invalid authentication token subject.", 401);
  }

  const exp = typeof claims.exp === "number" ? claims.exp : NaN;
  if (!Number.isFinite(exp) || exp <= nowSec - CLOCK_SKEW_SECONDS) {
    throw new FirebaseAuthError("Your sign-in session expired. Please sign in again.", 401);
  }

  const iat = typeof claims.iat === "number" ? claims.iat : NaN;
  if (!Number.isFinite(iat) || iat > nowSec + CLOCK_SKEW_SECONDS) {
    throw new FirebaseAuthError("Invalid authentication token issue time.", 401);
  }

  if (claims.auth_time !== undefined) {
    const authTime = typeof claims.auth_time === "number" ? claims.auth_time : NaN;
    if (!Number.isFinite(authTime) || authTime > nowSec + CLOCK_SKEW_SECONDS) {
      throw new FirebaseAuthError("Invalid authentication time claim.", 401);
    }
  }

  let signingKey: CryptoKey | null;
  try {
    signingKey = await getSigningKey({ kid, fetcher, nowMs });
  } catch {
    throw new Error("Unable to verify authentication keys right now.");
  }
  if (!signingKey) {
    throw new FirebaseAuthError("Unrecognized authentication signing key.", 401);
  }

  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signatureBytes = base64UrlDecodeToBytes(parts[2]);

  const signatureValid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    signingKey,
    signatureBytes as BufferSource,
    signingInput as BufferSource
  );
  if (!signatureValid) {
    throw new FirebaseAuthError("Invalid authentication token signature.", 401);
  }

  const firebaseClaim =
    claims.firebase && typeof claims.firebase === "object"
      ? (claims.firebase as Record<string, unknown>)
      : {};
  const signInProvider =
    typeof firebaseClaim.sign_in_provider === "string"
      ? firebaseClaim.sign_in_provider
      : "";
  const isAnonymous = signInProvider === "anonymous";
  const emailVerified = claims.email_verified === true;
  const email = typeof claims.email === "string" ? claims.email : "";

  if (isAnonymous && !allowAnonymous) {
    throw new FirebaseAuthError(
      "Guest access is disabled for JARVIS Managed AI. Please sign in with a verified account.",
      403
    );
  }
  if (!isAnonymous && !emailVerified) {
    throw new FirebaseAuthError(
      "Please verify your email address before using JARVIS AI.",
      403
    );
  }

  return {
    uid: sub,
    email,
    emailVerified,
    isAnonymous,
    signInProvider,
  };
}

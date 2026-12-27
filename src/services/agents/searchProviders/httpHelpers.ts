/**
 * Shared HTTP, URL, size-bounding, and untrusted-text sanitization helpers
 * for Web Search provider adapters (Phase 3).
 *
 * Security invariants:
 * - Bounded response reading prevents oversized payloads from exhausting mobile RAM.
 * - Minimal anonymous HTTPS GET requests (`credentials: "omit"`, no auth headers, no uid).
 * - Decodes HTML entities BEFORE stripping tags so encoded `<script>` payloads are removed.
 * - Rejects HTML/CAPTCHA challenge responses even on HTTP 200/202.
 * - Validates custom endpoints strictly (HTTPS only, no credentials, no loopback/private LAN hosts).
 */

import {
  MAX_SOURCE_NAME_LENGTH,
  MAX_SOURCE_SNIPPET_LENGTH,
  MAX_SOURCE_TITLE_LENGTH,
  redactAgentText,
  sanitizeAgentSourceUrl,
  sanitizeUntrustedText,
} from "../resultFormatter";
import type {
  NormalizedSearchItem,
  SearchFetchFunction,
  SearchProviderErrorCode,
} from "./types";

export const MAX_SEARCH_RESPONSE_BYTES = 512 * 1024; // 512 KiB hard ceiling

const ALLOWED_WIKIPEDIA_LANGUAGES: ReadonlySet<string> = new Set([
  "en",
  "bn",
  "es",
  "fr",
  "de",
  "hi",
  "ar",
  "pt",
  "ru",
  "ja",
  "zh",
  "it",
  "tr",
  "id",
  "ur",
]);

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

const HTML_ENTITY_PATTERN = /&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos|nbsp);/gi;

const HTML_CHALLENGE_MARKUP_PATTERN =
  /(<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|cf-challenge|g-recaptcha|hcaptcha|anomaly-modal|bot\s+detection|verify\s+you\s+are\s+human)/i;

const PRIVATE_OR_LOCAL_HOST_PATTERNS: readonly RegExp[] = [
  /^localhost$/i,
  /\.local$/i,
  /\.localhost$/i,
  /^127\./,
  /^0\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^\[?::1\]?$/,
  /^\[?::\]?$/,
  /^\[?fe80:/i,
  /^\[?fc[0-9a-f]{2}:/i,
  /^\[?fd[0-9a-f]{2}:/i,
];

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

const BENGALI_SCRIPT_PATTERN = /[\u0980-\u09FF]/;
const PRIMARY_LANG_SUBTAG_PATTERN = /^[a-z]{2,3}$/;

export function normalizeLanguageCode(raw?: string): string {
  if (typeof raw !== "string") return "en";
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "bilingual") return "en";
  const base = trimmed.split(/[-_]/)[0];
  if (!PRIMARY_LANG_SUBTAG_PATTERN.test(base)) return "en";
  return ALLOWED_WIKIPEDIA_LANGUAGES.has(base) ? base : "en";
}

/**
 * Resolves a search language code from JARVIS AssistantLanguage ("en" | "bn" | "bilingual"),
 * standard/extended BCP-47 locale tags (e.g. "bn-BD", "en-US", "bn-BD-u-nu-latn"),
 * or untrusted/malformed input. Falls back safely to "en" (or "bn" for Bengali queries
 * when configured as "bilingual").
 */
export function resolveSearchLanguage(
  raw: unknown,
  query = ""
): string {
  if (typeof raw !== "string") return "en";
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "en";
  if (trimmed === "bilingual") {
    return BENGALI_SCRIPT_PATTERN.test(query) ? "bn" : "en";
  }
  return normalizeLanguageCode(trimmed);
}

export function decodeHtmlEntities(raw: string): string {
  return raw.replace(HTML_ENTITY_PATTERN, (match, token: string) => {
    const lower = token.toLowerCase();
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      if (Number.isInteger(code) && code >= 32 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return " ";
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      if (Number.isInteger(code) && code >= 32 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return " ";
    }
    return NAMED_HTML_ENTITIES[lower] ?? match;
  });
}

/**
 * Decodes HTML entities first, then strips tags, control chars, credential
 * tokens, and prompt-injection fence breakouts.
 */
export function sanitizeSearchText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  // Decode entities up to two passes so double-encoded markup (`&amp;lt;script&amp;gt;`) is neutralized too.
  let decoded = decodeHtmlEntities(raw);
  if (decoded.includes("&")) {
    decoded = decodeHtmlEntities(decoded);
  }
  return sanitizeUntrustedText(decoded, maxLen);
}

export function isLikelyHtmlOrChallenge(
  bodyText: string,
  contentType: string
): boolean {
  const lowerType = contentType.toLowerCase();
  if (lowerType.includes("text/html") || lowerType.includes("application/xhtml")) {
    return true;
  }
  const trimmed = bodyText.trimStart();
  if (trimmed.startsWith("<")) return true;
  if (HTML_CHALLENGE_MARKUP_PATTERN.test(trimmed.slice(0, 1_500))) {
    return true;
  }
  return false;
}

export type BoundedReadResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly code: "response_too_large" | "aborted" | "network_error"; readonly message: string };

/**
 * Reads a Fetch Response body enforcing a strict byte limit so oversized or
 * hostile responses cannot exhaust memory on mobile devices.
 */
export async function readBoundedResponseText(
  response: Response,
  maxBytes = MAX_SEARCH_RESPONSE_BYTES,
  signal?: AbortSignal
): Promise<BoundedReadResult> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return {
        ok: false,
        code: "response_too_large",
        message: `Search provider response exceeded the ${maxBytes}-byte safety limit.`,
      };
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => {});
          return {
            ok: false,
            code: "aborted",
            message: "Search request was cancelled.",
          };
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return {
            ok: false,
            code: "response_too_large",
            message: `Search provider response exceeded the ${maxBytes}-byte safety limit.`,
          };
        }
        chunks.push(value);
      }
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { ok: true, text: utf8Decoder.decode(merged) };
    } catch (err) {
      if (signal?.aborted || isAbortOrTimeoutError(err)) {
        return {
          ok: false,
          code: "aborted",
          message: "Search request was cancelled.",
        };
      }
      return {
        ok: false,
        code: "network_error",
        message: "Failed while reading search provider response.",
      };
    } finally {
      reader.releaseLock();
    }
  }

  try {
    const text = await response.text();
    if (utf8Encoder.encode(text).byteLength > maxBytes) {
      return {
        ok: false,
        code: "response_too_large",
        message: `Search provider response exceeded the ${maxBytes}-byte safety limit.`,
      };
    }
    return { ok: true, text };
  } catch (err) {
    if (signal?.aborted || isAbortOrTimeoutError(err)) {
      return {
        ok: false,
        code: "aborted",
        message: "Search request was cancelled.",
      };
    }
    return {
      ok: false,
      code: "network_error",
      message: "Failed while reading search provider response.",
    };
  }
}

export function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

export function classifyFetchError(
  err: unknown,
  externalSignal: AbortSignal,
  timedOut: boolean
): { readonly code: SearchProviderErrorCode; readonly message: string; readonly retryable: boolean } {
  if (externalSignal.aborted) {
    return {
      code: "aborted",
      message: "Search request was cancelled.",
      retryable: false,
    };
  }
  if (timedOut || (err && typeof err === "object" && (err as { name?: unknown }).name === "TimeoutError")) {
    return {
      code: "timeout",
      message: "Search provider timed out.",
      retryable: true,
    };
  }
  return {
    code: "network_error",
    message:
      redactAgentText(
        err instanceof Error ? err.message : "Network error while contacting search provider.",
        180
      ) || "Network error while contacting search provider.",
    retryable: true,
  };
}

export function createTimeoutLinkedSignal(
  externalSignal: AbortSignal,
  timeoutMs: number
): {
  readonly signal: AbortSignal;
  readonly didTimeout: () => boolean;
  readonly cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (externalSignal.aborted) {
    controller.abort();
  } else {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const boundedMs = Math.max(1, Math.min(timeoutMs, 30_000));
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, boundedMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      externalSignal.removeEventListener("abort", onExternalAbort);
    },
  };
}

export async function anonymousHttpsGet(
  fetchImpl: SearchFetchFunction,
  url: string,
  externalSignal: AbortSignal,
  timeoutMs: number
): Promise<
  | { readonly ok: true; readonly response: Response }
  | {
      readonly ok: false;
      readonly code: SearchProviderErrorCode;
      readonly message: string;
      readonly retryable: boolean;
    }
> {
  const safeUrl = sanitizeAgentSourceUrl(url);
  if (!safeUrl) {
    return {
      ok: false,
      code: "misconfigured",
      message: "Search provider URL must be a valid HTTPS endpoint without credentials.",
      retryable: false,
    };
  }

  const linked = createTimeoutLinkedSignal(externalSignal, timeoutMs);
  try {
    const response = await fetchImpl(safeUrl, {
      method: "GET",
      credentials: "omit",
      redirect: "follow",
      headers: {
        Accept: "application/json",
      },
      signal: linked.signal,
    });
    return { ok: true, response };
  } catch (err) {
    return {
      ok: false,
      ...classifyFetchError(err, externalSignal, linked.didTimeout()),
    };
  } finally {
    linked.cleanup();
  }
}

export function classifyHttpFailure(
  status: number,
  providerLabel: string
): {
  readonly code: SearchProviderErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly statusCode: number;
} {
  if (status === 429) {
    return {
      code: "rate_limited",
      message: `${providerLabel} is rate-limiting requests right now.`,
      retryable: true,
      statusCode: status,
    };
  }
  if (status === 401 || status === 403) {
    return {
      code: "blocked",
      message: `${providerLabel} blocked this request (HTTP ${status}).`,
      retryable: false,
      statusCode: status,
    };
  }
  if (status >= 500 && status <= 599) {
    return {
      code: "network_error",
      message: `${providerLabel} returned a temporary server error (HTTP ${status}).`,
      retryable: true,
      statusCode: status,
    };
  }
  return {
    code: "invalid_response",
    message: `${providerLabel} returned an unexpected HTTP status (${status}).`,
    retryable: false,
    statusCode: status,
  };
}

/**
 * Validates an optional user-configured HTTPS endpoint (e.g., private SearXNG).
 * Rejects non-HTTPS schemes, embedded credentials, and loopback / private LAN /
 * link-local hosts to mitigate client-side SSRF and local network probing.
 */
export function validateCustomHttpsEndpoint(rawUrl: unknown): string | null {
  const safeUrl = sanitizeAgentSourceUrl(rawUrl);
  if (!safeUrl) return null;
  try {
    const parsed = new URL(safeUrl);
    const hostname = parsed.hostname.toLowerCase();
    if (!hostname) return null;
    if (PRIVATE_OR_LOCAL_HOST_PATTERNS.some((re) => re.test(hostname))) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function buildNormalizedSearchItem(params: {
  readonly title: unknown;
  readonly url: unknown;
  readonly snippet: unknown;
  readonly source: string;
  readonly providerId: string;
  readonly retrievedAt: string;
  readonly publishedAt?: unknown;
}): NormalizedSearchItem | null {
  const safeUrl = sanitizeAgentSourceUrl(params.url);
  if (!safeUrl) return null;

  const title = sanitizeSearchText(params.title, MAX_SOURCE_TITLE_LENGTH);
  const snippet = sanitizeSearchText(params.snippet, MAX_SOURCE_SNIPPET_LENGTH);
  if (!title && !snippet) return null;

  const source = sanitizeSearchText(params.source, MAX_SOURCE_NAME_LENGTH) || "external";
  const publishedAt =
    typeof params.publishedAt === "string" && params.publishedAt.trim().length > 0
      ? redactAgentText(params.publishedAt, 64)
      : undefined;

  return Object.freeze({
    title: title || safeUrl,
    url: safeUrl,
    snippet,
    source,
    providerId: params.providerId,
    retrievedAt: params.retrievedAt,
    ...(publishedAt ? { publishedAt } : {}),
  });
}

export function deduplicateSearchItems(
  items: readonly NormalizedSearchItem[],
  limit: number
): readonly NormalizedSearchItem[] {
  const seen = new Set<string>();
  const output: NormalizedSearchItem[] = [];
  const cap = Math.max(0, Math.min(limit, 20));

  for (const item of items) {
    if (output.length >= cap) break;
    const key = item.url.replace(/#.*$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(item);
  }
  return Object.freeze(output);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

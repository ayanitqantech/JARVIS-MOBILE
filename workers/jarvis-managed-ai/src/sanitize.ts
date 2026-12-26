const SECRET_PATTERN =
  /\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-or-v1-[0-9A-Za-z\-_]{12,}|sk-or-[0-9A-Za-z\-_]{12,}|sk-ant-[0-9A-Za-z\-_]{12,}|sk-[0-9A-Za-z\-_]{12,}|sk_[0-9A-Za-z\-_]{12,}|hf_[0-9A-Za-z]{12,}|cf_[0-9A-Za-z\-_]{12,}|xai-[0-9A-Za-z\-_]{12,}|tvly-[0-9A-Za-z\-_]{12,}|BSA[0-9A-Za-z\-_]{12,})\b/g;

const FORWARDED_RATE_LIMIT_HEADERS = [
  "retry-after",
  "x-ratelimit-limit-requests",
  "x-ratelimit-limit-tokens",
  "x-ratelimit-remaining-requests",
  "x-ratelimit-remaining-tokens",
  "x-ratelimit-reset-requests",
  "x-ratelimit-reset-tokens",
] as const;

export function sanitizeErrorText(
  raw: string,
  secretsToScrub: string[] = []
): string {
  let clean = (raw || "").replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]");
  clean = clean.replace(SECRET_PATTERN, "[REDACTED]");
  for (const secret of secretsToScrub) {
    const trimmed = secret.trim();
    if (trimmed.length >= 6 && clean.includes(trimmed)) {
      clean = clean.split(trimmed).join("[REDACTED]");
    }
  }
  return clean.replace(/\s+/g, " ").trim().slice(0, 260);
}

export function copySafeRateLimitHeaders(
  source: Headers,
  target: Headers
): void {
  for (const name of FORWARDED_RATE_LIMIT_HEADERS) {
    const value = source.get(name);
    if (value) {
      target.set(name, value);
    }
  }
}

export function safeUpstreamErrorMessage(
  upstreamStatus: number,
  rawPayload: unknown,
  secretsToScrub: string[] = []
): string {
  if (upstreamStatus === 401 || upstreamStatus === 403) {
    return "JARVIS AI is temporarily unavailable. Please try again shortly.";
  }
  if (upstreamStatus === 429) {
    return "JARVIS AI is temporarily rate-limited. Please retry shortly.";
  }
  if (upstreamStatus >= 500) {
    return "JARVIS AI upstream service is temporarily unavailable. Please retry shortly.";
  }

  let candidate = "";
  if (typeof rawPayload === "string") {
    candidate = rawPayload;
  } else if (rawPayload && typeof rawPayload === "object") {
    const obj = rawPayload as {
      error?: string | { message?: string };
      message?: string;
    };
    if (typeof obj.error === "string") {
      candidate = obj.error;
    } else if (obj.error && typeof obj.error === "object" && typeof obj.error.message === "string") {
      candidate = obj.error.message;
    } else if (typeof obj.message === "string") {
      candidate = obj.message;
    }
  }

  const cleaned = sanitizeErrorText(candidate, secretsToScrub);
  if (
    !cleaned ||
    /api[_\s-]?key|authorization|invalid_api_key|incorrect api key|organization|billing|quota exceeded.*account/i.test(
      cleaned
    )
  ) {
    return upstreamStatus === 404
      ? "Requested model is not currently available."
      : "The AI request could not be completed.";
  }
  return cleaned;
}

export function mapUpstreamErrorStatus(upstreamStatus: number): number {
  // Never pass Groq 401/403 straight through to clients — those indicate a server-side
  // provider credential issue, NOT an expired user Firebase session.
  if (upstreamStatus === 401 || upstreamStatus === 403) {
    return 502;
  }
  if (
    upstreamStatus === 400 ||
    upstreamStatus === 404 ||
    upstreamStatus === 413 ||
    upstreamStatus === 422 ||
    upstreamStatus === 429 ||
    upstreamStatus === 502 ||
    upstreamStatus === 503 ||
    upstreamStatus === 504
  ) {
    return upstreamStatus;
  }
  return upstreamStatus >= 500 ? 502 : 400;
}

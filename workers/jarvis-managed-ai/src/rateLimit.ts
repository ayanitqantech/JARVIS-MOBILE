export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

const MAX_TRACKED_KEYS = 5_000;
const buckets = new Map<string, number[]>();

export function resetRateLimitBucketsForTests(): void {
  buckets.clear();
}

/**
 * Lightweight best-effort per-isolate sliding-window limiter.
 * Requires zero KV/Durable Object storage or paid Cloudflare bindings.
 */
export function checkSlidingWindowRateLimit(params: {
  key: string;
  limit: number;
  windowMs: number;
  nowMs?: number;
}): RateLimitResult {
  const { key, limit, windowMs, nowMs = Date.now() } = params;
  const cutoff = nowMs - windowMs;

  if (buckets.size >= MAX_TRACKED_KEYS && !buckets.has(key)) {
    const firstKey = buckets.keys().next().value;
    if (firstKey !== undefined) {
      buckets.delete(firstKey);
    }
  }

  const existing = buckets.get(key) || [];
  const active = existing.filter((ts) => ts > cutoff);

  if (active.length >= limit) {
    const oldest = active[0];
    const retryAfterMs = Math.max(1_000, oldest + windowMs - nowMs);
    buckets.set(key, active);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
      remaining: 0,
    };
  }

  active.push(nowMs);
  buckets.set(key, active);
  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.max(0, limit - active.length),
  };
}

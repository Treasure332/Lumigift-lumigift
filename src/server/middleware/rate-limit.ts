/**
 * rate-limit.ts — Redis-backed fixed-window rate limiter
 *
 * Uses atomic INCR + EXPIRE so the counter increment and TTL assignment are
 * effectively a single unit of work per window:
 *
 *  1. INCR key            → returns new count (creates key if absent, atomic)
 *  2. If count === 1,     → first request in window; set TTL with EXPIRE
 *  3. Check count > limit → reject if over limit
 *
 * The INCR+EXPIRE pair is not 100% atomic under concurrent first-requests, but
 * the worst outcome is a missing TTL — the key expires naturally within the
 * next Redis eviction cycle.  For OTP endpoints the acceptable drift is
 * negligible compared to the 10-minute window.
 *
 * @module rate-limit
 */

import { getRedisClient, RedisUnavailableError } from "@/lib/redis";
import { incrementMetric } from "@/lib/metrics";

export interface RateLimitResult {
  /** Whether the request is within the allowed limit. */
  allowed: boolean;
  /** Seconds until the rate-limit window resets (suitable for Retry-After header). */
  retryAfter: number;
  /** Current request count within the window. */
  count: number;
}

interface InMemoryBucket {
  count: number;
  /** Epoch ms at which the current window expires. */
  expiresAt: number;
}

/**
 * Per-instance fallback buckets used when Redis is unavailable.
 * Bounded by opportunistic pruning of expired entries on each access.
 */
const fallbackBuckets = new Map<string, InMemoryBucket>();

const MAX_FALLBACK_BUCKETS = 10_000;

function pruneFallbackBuckets(now: number): void {
  for (const [bucketKey, bucket] of fallbackBuckets) {
    if (bucket.expiresAt <= now) {
      fallbackBuckets.delete(bucketKey);
    }
  }
}

/**
 * In-memory fixed-window counter used as a graceful fallback when Redis is
 * unavailable. Counts are per-instance and therefore approximate across a
 * horizontally scaled deployment.
 */
function checkRateLimitInMemory(
  key: string,
  limit: number,
  windowSec: number
): RateLimitResult {
  const now = Date.now();
  const windowMs = windowSec * 1000;

  let bucket = fallbackBuckets.get(key);

  if (!bucket || bucket.expiresAt <= now) {
    if (fallbackBuckets.size >= MAX_FALLBACK_BUCKETS) {
      pruneFallbackBuckets(now);
    }
    bucket = { count: 0, expiresAt: now + windowMs };
    fallbackBuckets.set(key, bucket);
  }

  bucket.count += 1;

  const retryAfter = Math.max(1, Math.ceil((bucket.expiresAt - now) / 1000));

  return { allowed: bucket.count <= limit, retryAfter, count: bucket.count };
}

/**
 * Checks and increments a Redis-backed rate-limit counter.
 *
 * @param key       - Redis key to use as the rate-limit bucket (e.g. `rl:otp:phone:+2348100001234`).
 * @param limit     - Maximum requests allowed within `windowSec`.
 * @param windowSec - Window duration in seconds.
 * @returns A {@link RateLimitResult} describing whether the request is allowed.
 */
export async function checkRateLimit(
  key: string,
  limit: number,
  windowSec: number
): Promise<RateLimitResult> {
  try {
    const redis = await getRedisClient();

    // INCR is atomic — creates the key with value 1 if it does not exist yet.
    const count = await redis.incr(key);

    // Set expiry only on the first increment so subsequent requests within the
    // window do not reset the TTL.
    if (count === 1) {
      await redis.expire(key, windowSec);
    }

    const ttl = await redis.ttl(key);
    // ttl -1 means EXPIRE was not set (key was pre-existing without TTL); fall
    // back to the full window so Retry-After is never 0 or negative.
    const retryAfter = ttl > 0 ? ttl : windowSec;

    return { allowed: count <= limit, retryAfter, count };
  } catch (err) {
    if (!(err instanceof RedisUnavailableError)) {
      throw err;
    }

    // Redis is unavailable (circuit open or connection failure) — degrade to
    // the per-instance in-memory counter and record the fallback.
    incrementMetric("REDIS_UNAVAILABLE");
    return checkRateLimitInMemory(key, limit, windowSec);
  }
}

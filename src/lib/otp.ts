import { createHash, randomInt } from "crypto";
import { withRedis } from "@/lib/redis";
import { auditService } from "@/services/audit.service";

const OTP_TTL = 600; // 10 minutes
const MAX_ATTEMPTS = 5;

/** Number of failed verifications before exponential back-off kicks in. */
const BACKOFF_THRESHOLD = 3;
/** Maximum back-off delay in seconds (15 minutes). */
const MAX_BACKOFF_SECONDS = 900;
/** Rolling window (seconds) used to count failures toward a lockout. */
const FAILURE_WINDOW_SECONDS = 3600;
/** Number of failures within the window that triggers a lockout. */
const LOCKOUT_THRESHOLD = 10;
/** Duration of a lockout in seconds (1 hour). */
const LOCKOUT_SECONDS = 3600;

/** Hashes the phone number so raw numbers are never used as Redis keys. */
function phoneHash(phone: string): string {
  return createHash("sha256").update(phone).digest("hex");
}

/**
 * Computes the back-off delay (in seconds) for a given failure count.
 * Returns 0 below the threshold, otherwise 2^n capped at 15 minutes.
 */
export function backoffSeconds(failures: number): number {
  if (failures < BACKOFF_THRESHOLD) return 0;
  const exponent = failures - BACKOFF_THRESHOLD + 1;
  return Math.min(2 ** exponent, MAX_BACKOFF_SECONDS);
}

const lockKey = (hash: string) => `otp:lock:${hash}`;
const backoffKey = (hash: string) => `otp:backoff:${hash}`;
const failuresKey = (hash: string) => `otp:failures:${hash}`;
======

<<<<<<< SEARCH
export type VerifyResult = { success: true } | { success: false; locked: boolean; message: string };
=======
export type VerifyResult =
  | { success: true }
  | { success: false; locked: boolean; message: string; retryAfter?: number };
======

<<<<<<< SEARCH
export async function verifyOtp(phone: string, otp: string): Promise<VerifyResult> {
  return withRedis("otp_verify", async (redis) => {
    const stored = await redis.get(`otp:${phone}`);

    if (!stored) {
      return {
        success: false,
        locked: false,
        message: "OTP expired or not found. Please request a new one.",
      };
    }

    const attempts = await redis.incr(`otp:attempts:${phone}`);
    if (attempts === 1) {
      // Align attempts TTL with the OTP TTL
      const ttl = await redis.ttl(`otp:${phone}`);
      if (ttl > 0) await redis.expire(`otp:attempts:${phone}`, ttl);
    }

    if (attempts > MAX_ATTEMPTS) {
      await redis.del(`otp:${phone}`);
      return {
        success: false,
        locked: true,
        message: "Too many failed attempts. Please request a new OTP.",
      };
    }

    if (otp !== stored) {
      if (attempts === MAX_ATTEMPTS) {
        await redis.del(`otp:${phone}`);
        return {
          success: false,
          locked: true,
          message: "Too many failed attempts. Please request a new OTP.",
        };
      }
      return { success: false, locked: false, message: "Invalid OTP." };
    }

    // Success — clean up
    await redis.del(`otp:${phone}`);
    await redis.del(`otp:attempts:${phone}`);
    return { success: true };
  });
}
=======
export async function verifyOtp(phone: string, otp: string): Promise<VerifyResult> {
  const hash = phoneHash(phone);

  return withRedis("otp_verify", async (redis) => {
    // Hard lockout check (10 failures within an hour => 1 hour lock).
    const lockTtl = await redis.ttl(lockKey(hash));
    if (lockTtl > 0) {
      return {
        success: false,
        locked: true,
        message: "Too many failed attempts. This phone number is temporarily locked.",
        retryAfter: lockTtl,
      };
    }

    // Exponential back-off check after repeated failures.
    const backoffUntil = Number((await redis.get(backoffKey(hash))) ?? 0);
    const now = Date.now();
    if (backoffUntil > now) {
      const retryAfter = Math.ceil((backoffUntil - now) / 1000);
      return {
        success: false,
        locked: false,
        message: `Too many failed attempts. Please try again in ${retryAfter} seconds.`,
        retryAfter,
      };
    }

    const stored = await redis.get(`otp:${phone}`);

    if (!stored) {
      return {
        success: false,
        locked: false,
        message: "OTP expired or not found. Please request a new one.",
      };
    }

    const attempts = await redis.incr(`otp:attempts:${phone}`);
    if (attempts === 1) {
      // Align attempts TTL with the OTP TTL
      const ttl = await redis.ttl(`otp:${phone}`);
      if (ttl > 0) await redis.expire(`otp:attempts:${phone}`, ttl);
    }

    if (attempts > MAX_ATTEMPTS) {
      await redis.del(`otp:${phone}`);
      return {
        success: false,
        locked: true,
        message: "Too many failed attempts. Please request a new OTP.",
      };
    }

    if (otp !== stored) {
      // Record the failure for back-off and lockout accounting.
      const failures = await redis.incr(failuresKey(hash));
      if (failures === 1) {
        await redis.expire(failuresKey(hash), FAILURE_WINDOW_SECONDS);
      }

      if (failures >= LOCKOUT_THRESHOLD) {
        await redis.set(lockKey(hash), "1", { EX: LOCKOUT_SECONDS });
        await redis.del(`otp:${phone}`);
        await redis.del(`otp:attempts:${phone}`);
        await redis.del(backoffKey(hash));
        await auditService.log({
          action: "otp.phone_locked",
          actor: hash,
          metadata: { reason: "otp_brute_force", failures },
        });
        return {
          success: false,
          locked: true,
          message: "Too many failed attempts. This phone number is temporarily locked.",
          retryAfter: LOCKOUT_SECONDS,
        };
      }

      const delay = backoffSeconds(failures);
      if (delay > 0) {
        await redis.set(backoffKey(hash), String(Date.now() + delay * 1000), {
          EX: delay,
        });
      }

      if (attempts === MAX_ATTEMPTS) {
        await redis.del(`otp:${phone}`);
        return {
          success: false,
          locked: true,
          message: "Too many failed attempts. Please request a new OTP.",
        };
      }
      return {
        success: false,
        locked: false,
        message: "Invalid OTP.",
        ...(delay > 0 ? { retryAfter: delay } : {}),
      };
    }

    // Success — clean up
    await redis.del(`otp:${phone}`);
    await redis.del(`otp:attempts:${phone}`);
    await redis.del(backoffKey(hash));
    return { success: true };
  });
}

/**
 * Stores a one-time password for the given phone number in Redis.
 * Any previous OTP and its attempt counter are replaced atomically.
 *
 * @param phone - E.164-formatted phone number used as the Redis key namespace.
 * @param otp - The 6-digit OTP string to store.
 * @returns Resolves when the OTP has been persisted.
 */
export async function storeOtp(phone: string, otp: string): Promise<void> {
  await withRedis("otp_store", async (redis) => {
    await redis.set(`otp:${phone}`, otp, { EX: OTP_TTL });
    await redis.del(`otp:attempts:${phone}`);
  });
}

/** Generates a 6-digit OTP from a CSPRNG (Math.random is predictable — pentest finding PT-08). */
export function generateOtp(): string {
  return randomInt(100000, 1000000).toString();
}

export type VerifyResult = { success: true } | { success: false; locked: boolean; message: string };

/**
 * Verifies a one-time password submitted by the user.
 *
 * Behaviour:
 * - Returns `{ success: true }` and cleans up Redis keys on a correct match.
 * - Returns `{ success: false, locked: false }` for an incorrect OTP (up to
 *   `MAX_ATTEMPTS - 1` times).
 * - Returns `{ success: false, locked: true }` and deletes the OTP once the
 *   attempt counter reaches `MAX_ATTEMPTS`, preventing brute-force attacks.
 * - Returns `{ success: false, locked: false }` when the OTP has expired or
 *   was never issued.
 *
 * @param phone - E.164-formatted phone number identifying the OTP session.
 * @param otp - The OTP string submitted by the user.
 * @returns A {@link VerifyResult} describing the outcome.
 */
export async function verifyOtp(phone: string, otp: string): Promise<VerifyResult> {
  return withRedis("otp_verify", async (redis) => {
    const stored = await redis.get(`otp:${phone}`);

    if (!stored) {
      return {
        success: false,
        locked: false,
        message: "OTP expired or not found. Please request a new one.",
      };
    }

    const attempts = await redis.incr(`otp:attempts:${phone}`);
    if (attempts === 1) {
      // Align attempts TTL with the OTP TTL
      const ttl = await redis.ttl(`otp:${phone}`);
      if (ttl > 0) await redis.expire(`otp:attempts:${phone}`, ttl);
    }

    if (attempts > MAX_ATTEMPTS) {
      await redis.del(`otp:${phone}`);
      return {
        success: false,
        locked: true,
        message: "Too many failed attempts. Please request a new OTP.",
      };
    }

    if (otp !== stored) {
      if (attempts === MAX_ATTEMPTS) {
        await redis.del(`otp:${phone}`);
        return {
          success: false,
          locked: true,
          message: "Too many failed attempts. Please request a new OTP.",
        };
      }
      return { success: false, locked: false, message: "Invalid OTP." };
    }

    // Success — clean up
    await redis.del(`otp:${phone}`);
    await redis.del(`otp:attempts:${phone}`);
    return { success: true };
  });
}

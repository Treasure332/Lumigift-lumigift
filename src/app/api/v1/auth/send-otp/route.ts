import { NextRequest, NextResponse } from "next/server";
import { sendOtp } from "@/lib/sms";
import { withErrorHandler, withCsrf } from "@/server/middleware";
import { RedisUnavailableError, withRedis } from "@/lib/redis";
import { normalizePhone } from "@/lib/phone";
import { validateBody, sendOtpSchema } from "@/server/validation";
import type { ApiResponse } from "@/types";

// Uniform success message — never reveal whether the number is registered.
const OTP_RESPONSE = { message: "If this number is registered, an OTP has been sent." };

async function checkRateLimit(
  key: string,
  limit: number,
  windowSec: number
): Promise<{ allowed: boolean; retryAfter: number }> {
  return withRedis("otp_rate_limit", async (redis) => {
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, windowSec);
    const ttl = await redis.ttl(key);
    return { allowed: count <= limit, retryAfter: ttl };
  });
}

export const POST = withErrorHandler(
  withCsrf(async (req: NextRequest) => {
    const validation = await validateBody(req, sendOtpSchema);
    if (!validation.success) return validation.response;
    const { phone: rawPhone } = validation.data;
    // Normalize before using as a rate-limit key / sending — otherwise the
    // per-phone limit is trivially bypassed by varying formatting
    // (+234..., 0..., with spaces/dashes) for the same underlying number.
    const phone = normalizePhone(rawPhone);
    if (!phone) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Invalid phone number. Please provide a valid Nigerian number." },
        { status: 400 }
      );
    }

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";

    try {
      // Per-phone: 3 requests per 10 minutes
      const phoneCheck = await checkRateLimit(`rl:otp:phone:${phone}`, 3, 600);
      if (!phoneCheck.allowed) {
        return NextResponse.json<ApiResponse<never>>(
          { success: false, error: "Too many OTP requests for this number." },
          { status: 429, headers: { "Retry-After": String(phoneCheck.retryAfter) } }
        );
      }

      // Per-IP: 10 requests per hour
      const ipCheck = await checkRateLimit(`rl:otp:ip:${ip}`, 10, 3600);
      if (!ipCheck.allowed) {
        return NextResponse.json<ApiResponse<never>>(
          { success: false, error: "Too many OTP requests from this IP." },
          { status: 429, headers: { "Retry-After": String(ipCheck.retryAfter) } }
        );
      }

      await sendOtp(phone);
    } catch (err) {
      if (err instanceof RedisUnavailableError) {
        return NextResponse.json<ApiResponse<never>>(
          {
            success: false,
            error: "OTP service is temporarily unavailable. Please try again later.",
            code: "REDIS_UNAVAILABLE",
          },
          { status: 503 }
        );
      }
      throw err;
    }

    // Always return the same body regardless of whether the number is registered.
    return NextResponse.json<ApiResponse<{ message: string }>>({
      success: true,
      data: OTP_RESPONSE,
    });
  })
);

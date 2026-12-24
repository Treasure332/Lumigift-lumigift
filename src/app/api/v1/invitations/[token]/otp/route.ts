import { NextRequest, NextResponse } from "next/server";
import { sendOtp } from "@/lib/sms";
import { storeOtp } from "@/lib/otp";
import { getRedisClient } from "@/lib/redis";
import { validateInvitationToken } from "@/server/services/invitation.service";
import { withErrorHandler, withCsrf } from "@/server/middleware";
import type { ApiResponse } from "@/types";

/**
 * Sends a phone-verification OTP for an invitation claim (issue #723).
 *
 * The invitation JWT is validated before any OTP is dispatched, so SMS spend
 * cannot be triggered by guessing URLs. Rate limits mirror the login OTP route
 * (3 per phone per 10 minutes, 10 per IP per hour).
 */

const OTP_RESPONSE = { message: "If this invitation is valid, an OTP has been sent." };

async function checkRateLimit(
  key: string,
  limit: number,
  windowSec: number
): Promise<{ allowed: boolean; retryAfter: number }> {
  const redis = await getRedisClient();
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, windowSec);
  const ttl = await redis.ttl(key);
  return { allowed: count <= limit, retryAfter: ttl };
}

export const POST = withErrorHandler(
  withCsrf(async (req: NextRequest, context: unknown) => {
    const { params } = context as { params: { token: string } };

    const invitation = await validateInvitationToken(params.token);
    if (!invitation) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Invitation not found or expired" },
        { status: 404 }
      );
    }

    const phone = invitation.recipientPhone;
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";

    const phoneCheck = await checkRateLimit(`rl:claim-otp:phone:${phone}`, 3, 600);
    if (!phoneCheck.allowed) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Too many OTP requests for this number." },
        { status: 429, headers: { "Retry-After": String(phoneCheck.retryAfter) } }
      );
    }

    const ipCheck = await checkRateLimit(`rl:claim-otp:ip:${ip}`, 10, 3600);
    if (!ipCheck.allowed) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Too many OTP requests from this IP." },
        { status: 429, headers: { "Retry-After": String(ipCheck.retryAfter) } }
      );
    }

    const otp = await sendOtp(phone);
    await storeOtp(phone, otp);

    if (process.env.NODE_ENV === "development") {
      console.warn(`[DEV] Claim OTP for masked recipient: ${phone.slice(-4)}`);
    }

    return NextResponse.json<ApiResponse<{ message: string }>>({
      success: true,
      data: OTP_RESPONSE,
    });
  })
);

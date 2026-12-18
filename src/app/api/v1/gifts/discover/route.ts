import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { GIFT_THEME_IDS } from "@/lib/giftThemes";
import { normalizePhone } from "@/lib/phone";
import { withErrorHandler, withCsrf, rateLimit } from "@/server/middleware";
import {
  discoverGiftsForRecipient,
  verificationFailed,
  type DiscoveredGift,
} from "@/server/services/claim-discovery.service";
import type { ApiResponse } from "@/types";
import { listPublicDiscoveryItems } from "@/server/services/public-discovery.service";

const discoverSchema = z.object({
  phone: z.string().min(1).max(32),
  otp: z.string().regex(/^\d{6}$/),
});

const publicDiscoveryQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(40).default(20),
    minAmount: z.coerce.number().int().min(0).max(5_000_000).default(0),
    maxAmount: z.coerce.number().int().min(0).max(5_000_000).default(5_000_000),
    occasion: z.enum(GIFT_THEME_IDS).optional(),
  })
  .refine((filters) => filters.minAmount <= filters.maxAmount, {
    message: "minAmount must be less than or equal to maxAmount",
  });

// Per-IP: 10 discovery attempts per 10 minutes (OTP itself locks after 5 bad codes)
const IP_LIMIT = 10;
const IP_WINDOW_MS = 10 * 60 * 1000;

/** GET /api/v1/gifts/discover — public, PII-safe discover feed. */
export const GET = withErrorHandler(async (req: NextRequest) => {
  const parsed = publicDiscoveryQuery.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries())
  );
  if (!parsed.success) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Invalid discovery filters", code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }

  const result = await listPublicDiscoveryItems(parsed.data);
  return NextResponse.json<ApiResponse<typeof result>>(
    { success: true, data: result },
    { headers: { "Cache-Control": "public, max-age=30, stale-while-revalidate=60" } }
  );
});

/**
 * POST /api/v1/gifts/discover — recipient claim discovery (Issue #148).
 *
 * Body: `{ phone, otp }`. Returns the gifts addressed to `phone` once the OTP
 * is verified. Malformed input, unknown numbers and wrong codes all return the
 * identical 401 body so the endpoint never reveals whether a gift exists.
 */
export const POST = withErrorHandler(
  withCsrf(async (req: NextRequest) => {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
    if (!rateLimit(`discover:ip:${ip}`, IP_LIMIT, IP_WINDOW_MS)) {
      return NextResponse.json<ApiResponse<never>>(
        {
          success: false,
          error: "Too many attempts. Please try again later.",
          code: "RATE_LIMIT_EXCEEDED",
        },
        { status: 429 }
      );
    }

    const parsed = discoverSchema.safeParse(await req.json().catch(() => null));
    const phone = parsed.success ? normalizePhone(parsed.data.phone) : null;
    if (!parsed.success || !phone) throw verificationFailed();

    const gifts = await discoverGiftsForRecipient(phone, parsed.data.otp);

    return NextResponse.json<ApiResponse<{ gifts: DiscoveredGift[] }>>({
      success: true,
      data: { gifts },
    });
  })
);

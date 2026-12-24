/**
 * GET /api/v1/claim/validate?token=<JWT>
 *
 * Validates a deep-link claim token (Issue #701) and returns the gift it
 * refers to.  The claim page calls this on load so the recipient never has to
 * manually paste a token.
 *
 * Responses:
 *   200 { success: true, data: Gift }     — token is valid; gift returned
 *   400 { success: false, error, code }   — token missing
 *   401 { success: false, error, code: "TOKEN_EXPIRED" | "TOKEN_INVALID" }
 *   404 { success: false, error }         — gift not found
 */

import { NextRequest, NextResponse } from "next/server";
import { validateClaimToken } from "@/server/services/claim-token.service";
import { getGiftById } from "@/server/services/gift.service";
import type { ApiResponse, Gift } from "@/types";

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const token = searchParams.get("token");

  if (!token) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Missing token query parameter" },
      { status: 400 }
    );
  }

  const validation = await validateClaimToken(token);

  if (!validation.valid) {
    const isExpired = validation.reason === "expired";
    return NextResponse.json<ApiResponse<never>>(
      {
        success: false,
        error: isExpired
          ? "This claim link has expired. Please contact the sender."
          : "This claim link is invalid or has already been used.",
        code: isExpired ? "TOKEN_EXPIRED" : "TOKEN_INVALID",
      },
      { status: 401 }
    );
  }

  const gift = await getGiftById(validation.giftId);
  if (!gift) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Gift not found." },
      { status: 404 }
    );
  }

  return NextResponse.json<ApiResponse<Gift>>({ success: true, data: gift });
}

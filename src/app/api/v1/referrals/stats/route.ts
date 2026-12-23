/**
 * GET /api/v1/referrals/stats
 *
 * Returns the authenticated user's referral count and reward totals:
 * referralCount, pendingRewardsNgn, paidRewardsNgn.
 *
 * Issue #695 — Referral programme reward tracking.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { withErrorHandler } from "@/server/middleware";
import { setPrivateNoStore } from "@/lib/cache";
import {
  getReferralStats,
  isReferralEnabled,
  type ReferralStats,
} from "@/server/services/referral.service";
import type { ApiResponse } from "@/types";

export const GET = withErrorHandler(async (_req: NextRequest) => {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Unauthorized", code: "UNAUTHORIZED" },
      { status: 401 }
    );
  }

  if (!isReferralEnabled()) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Referral programme is not available", code: "NOT_FOUND" },
      { status: 404 }
    );
  }

  const stats = await getReferralStats(userId);

  return setPrivateNoStore(
    NextResponse.json<ApiResponse<ReferralStats>>({ success: true, data: stats })
  );
});

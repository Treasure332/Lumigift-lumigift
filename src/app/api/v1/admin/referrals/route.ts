/**
 * GET /api/v1/admin/referrals
 *
 * Returns referral attribution data for the admin dashboard.
 * Shows referrer, referee, status, and credit information.
 *
 * Issue #328 — Admin dashboard shows referral attribution.
 * Issue #649 — Structured audit log for admin actions.
 */
import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, validateQuery } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import { setPrivateNoStore } from "@/lib/cache";
import {
  getReferralAttribution,
  type ReferralAttribution,
} from "@/server/services/referral.service";
import { createAuditLog } from "@/server/services/audit.service";
import { adminReferralsQuerySchema } from "@/types/schemas";
import type { ApiResponse } from "@/types";

export const GET = withErrorHandler(async (req: NextRequest) => {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;

  const query = validateQuery(req.nextUrl.searchParams, adminReferralsQuerySchema);
  if (!query.success) return query.response;
  const { limit, offset } = query.data;

  const referrals = await getReferralAttribution(limit, offset);

  await createAuditLog({
    actor: auth.userId,
    action: "view_referrals",
    resourceType: "referral",
    resourceId: "list",
    metadata: { limit, offset },
  });

  return setPrivateNoStore(
    NextResponse.json<ApiResponse<{ referrals: ReferralAttribution[]; count: number }>>({
      success: true,
      data: { referrals, count: referrals.length },
    })
  );
});

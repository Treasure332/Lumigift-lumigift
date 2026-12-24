import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getGiftById } from "@/server/services/gift.service";
import {
  getCancellationEligibility,
  type CancellationEligibility,
} from "@/server/services/cancellation.service";
import { withErrorHandler } from "@/server/middleware";
import type { ApiResponse } from "@/types";

/**
 * GET /api/v1/gifts/[id]/cancel — previews whether the sender may cancel the
 * gift and what the consequences are. The cancellation itself is
 * `DELETE /api/v1/gifts/[id]`.
 *
 * The preview reflects the refund rules from issue #717: cancellation is only
 * eligible for gifts in `pending_payment`, `funded`, or `locked` state, and
 * the response includes the refund outcome metadata (`refund_status`,
 * `refund_reference`) so the client can show the refund state.
 */
export const GET = withErrorHandler(async (_req: NextRequest, context: unknown) => {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const { params } = context as { params: { id: string } };
  const gift = await getGiftById(params.id);
  const userId = (session.user as { id: string }).id;

  if (!gift || gift.senderId !== userId) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Gift not found" },
      { status: 404 }
    );
  }

  const eligibility = getCancellationEligibility(gift);

  return NextResponse.json<ApiResponse<CancellationEligibility>>({
    success: true,
    data: {
      ...eligibility,
      refundStatus: gift.refundStatus ?? null,
      refundReference: gift.refundReference ?? null,
    },
  });
});
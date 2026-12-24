/**
 * GET /api/v1/business/campaigns/:id — Campaign dashboard summary
 *
 * Returns only campaigns owned by the calling business account; others get 404.
 * Issue #696 — Business gifting dashboard.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { withAuth, withErrorHandler, AppError, ERROR_CODES } from "@/server/middleware";
import {
  assertBusinessAccount,
  getBulkGiftOrder,
  summarizeCampaign,
} from "@/server/services/business.service";

export const GET = withErrorHandler(
  withAuth(async (_req: NextRequest, context?: unknown) => {
    const session = await getServerSession(authOptions);
    const userId = (session!.user as { id: string }).id;
    await assertBusinessAccount(userId);

    const { id } = await (context as { params: Promise<{ id: string }> }).params;
    const order = await getBulkGiftOrder(userId, id);
    if (!order) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Campaign not found", 404);
    }

    return NextResponse.json({ success: true, data: summarizeCampaign(order) });
  })
);

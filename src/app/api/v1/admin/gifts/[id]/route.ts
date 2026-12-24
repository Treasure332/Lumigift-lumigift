import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, rateLimit, ERROR_CODES, validateBody } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import { adminGetGift } from "@/server/services/admin-gift.service";
import { setGiftGracePeriod } from "@/server/services/scheduler.service";
import { createAuditLog, getAuditLogsForResource } from "@/server/services/audit.service";
import { giftGracePeriodSchema } from "@/types/schemas";
import type { ApiResponse, Gift } from "@/types";

export const GET = withErrorHandler(async (req: NextRequest, context: unknown) => {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;

  if (!rateLimit(`admin:${auth.userId}`, 60, 60_000)) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Too many requests", code: "RATE_LIMITED" },
      { status: 429 }
    );
  }

  const { params } = context as { params: { id: string } };
  const gift = adminGetGift(params.id);

  if (!gift) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Gift not found", code: ERROR_CODES.GIFT_NOT_FOUND },
      { status: 404 }
    );
  }

  await createAuditLog({
    actor: auth.userId,
    action: "view_gift",
    resourceType: "gift",
    resourceId: gift.id,
    metadata: { route: "GET /api/v1/admin/gifts/:id" },
  });

  return NextResponse.json<ApiResponse<Gift>>({ success: true, data: gift });
});

/**
 * GET /api/v1/admin/gifts/:id/audit-trail
 *
 * Returns the audit trail for a single gift so the admin dashboard can render
 * it on the gift detail view.
 */
export const getAuditTrail = withErrorHandler(async (req: NextRequest, context: unknown) => {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;

  if (!rateLimit(`admin:${auth.userId}`, 60, 60_000)) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Too many requests", code: "RATE_LIMITED" },
      { status: 429 }
    );
  }

  const { params } = context as { params: { id: string } };
  const gift = adminGetGift(params.id);

  if (!gift) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Gift not found", code: ERROR_CODES.GIFT_NOT_FOUND },
      { status: 404 }
    );
  }

  const logs = await getAuditLogsForResource("gift", gift.id);

  return NextResponse.json<ApiResponse<typeof logs>>({ success: true, data: logs });
});

/**
 * PATCH /api/v1/admin/gifts/:id
 *
 * Waives (`graceDays: 0`) or shortens the expiry grace period for a gift in
 * `expired_pending_refund`. Body: `{ "graceDays": number }`.
 */
export const PATCH = withErrorHandler(async (req: NextRequest, context: unknown) => {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;

  const { params } = context as { params: { id: string } };
  const parsed = await validateBody(req, giftGracePeriodSchema);
  if (!parsed.success) return parsed.response;
  const { graceDays } = parsed.data;

  const updated = await setGiftGracePeriod(params.id, graceDays);
  if (!updated) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Gift not found or not in grace period" },
      { status: 404 }
    );
  }

  await createAuditLog({
    actor: auth.userId,
    action: "set_grace_period",
    resourceType: "gift",
    resourceId: params.id,
    metadata: { graceDays },
  });

  return NextResponse.json<ApiResponse<{ giftId: string; graceDays: number }>>({
    success: true,
    data: { giftId: params.id, graceDays },
  });
});

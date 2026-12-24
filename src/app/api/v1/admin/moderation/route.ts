/**
 * GET  /api/v1/admin/moderation
 * POST /api/v1/admin/moderation  — resolve a report
 *
 * Admin-only endpoints for the gift message moderation queue.
 * Issue #149 — Gift message moderation & reporting.
 */
import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, AppError, ERROR_CODES, validateBody } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import { getModerationQueue, resolveReport } from "@/server/services/moderation.service";
import { createAuditLog } from "@/server/services/audit.service";
import { resolveReportSchema } from "@/types/schemas";
import type { ApiResponse, MessageReport } from "@/types";

/** Returns all pending and resolved reports sorted newest-first (admin only). */
export const GET = withErrorHandler(async (_req: NextRequest) => {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;

  const queue = await getModerationQueue();
  return NextResponse.json<ApiResponse<Awaited<ReturnType<typeof getModerationQueue>>>>({
    success: true,
    data: queue,
  });
});

/**
 * Resolves a report and performs the selected moderation action.
 * Body: `{ reportId, action: 'approved' | 'warned' | 'cancelled' | 'banned' }`
 */
export const POST = withErrorHandler(async (req: NextRequest) => {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;

  const parsed = await validateBody(req, resolveReportSchema);
  if (!parsed.success) return parsed.response;
  const { reportId, action } = parsed.data;

  const resolved = resolveReport(reportId, action);
  if (!resolved) {
    throw new AppError(ERROR_CODES.GIFT_NOT_FOUND, "Report not found", 404);
  }

  await createAuditLog({
    actor: auth.userId,
    action: "moderation_resolve",
    resourceType: "message_report",
    resourceId: reportId,
    metadata: {
      moderationAction: action,
      giftId: resolved.giftId,
      messageId: resolved.messageId,
    },
  });

  return NextResponse.json<ApiResponse<MessageReport>>({ success: true, data: resolved });
});

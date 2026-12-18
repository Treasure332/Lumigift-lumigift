/**
 * GET  /api/v1/admin/moderation
 * POST /api/v1/admin/moderation  — resolve a report
 *
 * Admin-only endpoints for the gift message moderation queue.
 * Issue #149 — Gift message moderation & reporting.
 */
import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, AppError, ERROR_CODES } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import {
  getModerationQueue,
  getModerationReport,
  resolveReport,
} from "@/server/services/moderation.service";
import { getGiftById } from "@/server/services/gift.service";
import { cancelGiftForSender } from "@/server/services/cancellation.service";
import { createAuditLog } from "@/server/services/audit.service";
import { sendModerationNoticeEmail } from "@/lib/email";
import pool from "@/lib/db";
import type { ApiResponse, MessageReport, ModerationAction } from "@/types";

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

  const body = await req.json().catch(() => null);

  if (!body || typeof body.reportId !== "string" || !body.reportId.trim()) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "reportId is required", 400);
  }

  const validActions: ModerationAction[] = ["approved", "removed", "warned", "cancelled", "banned"];
  if (!validActions.includes(body.action)) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `action must be one of: ${validActions.join(", ")}`,
      400
    );
  }

  const report = await getModerationReport(body.reportId);
  if (!report) {
    throw new AppError(ERROR_CODES.GIFT_NOT_FOUND, "Report not found", 404);
  }

  if (body.action === "cancelled") {
    const gift = await getGiftById(report.giftId);
    if (!gift) throw new AppError(ERROR_CODES.GIFT_NOT_FOUND, "Gift not found", 404);
    await cancelGiftForSender(gift, "admin");
  } else if (body.action === "banned") {
    if (!report.senderId) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Gift sender not found", 409);
    }
    const banned = await pool.query(
      "UPDATE users SET is_banned = TRUE WHERE id = $1 AND is_banned = FALSE",
      [report.senderId]
    );
    if (banned.rowCount === 0) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Sender is already banned", 409);
    }
  }

  const auditEvents: Record<ModerationAction, Parameters<typeof createAuditLog>[0]["eventType"]> = {
    approved: "moderation_report_dismissed",
    removed: "moderation_report_dismissed",
    warned: "moderation_sender_warned",
    cancelled: "moderation_gift_cancelled",
    banned: "moderation_sender_banned",
  };
  await createAuditLog({
    eventType: auditEvents[body.action as ModerationAction],
    userId: report.senderId ?? undefined,
    giftId: report.giftId,
    metadata: {
      reportId: report.id,
      adminId: auth.userId,
      action: body.action,
    },
  });

  const resolved = await resolveReport(body.reportId, body.action as ModerationAction);
  if (!resolved) {
    throw new AppError(ERROR_CODES.GIFT_NOT_FOUND, "Report was already resolved", 409);
  }

  let emailSent = false;
  if (!report.senderEmail) {
    console.error("[moderation] Sender has no email address; notification was not sent", {
      reportId: report.id,
    });
  } else {
    try {
      await sendModerationNoticeEmail(
        report.senderEmail,
        report.senderName ?? "Lumigift user",
        body.action === "removed" ? "warned" : body.action
      );
      emailSent = true;
    } catch (error) {
      console.error("[moderation] Failed to deliver sender notification", {
        reportId: report.id,
        err: error,
      });
    }
  }

  return NextResponse.json<ApiResponse<MessageReport & { emailSent: boolean }>>({
    success: true,
    data: { ...resolved, emailSent },
  });
});

/**
 * Persistent gift-message reports and admin moderation queue.
 */
import { randomUUID } from "crypto";
import pool from "@/lib/db";
import { sanitizeMessage } from "@/lib/sanitize";
import type { MessageReport, ModerationAction, ModerationStatus } from "@/types";

export interface ModerationQueueItem extends MessageReport {
  giftStatus: string | null;
  giftMessage: string | null;
  senderId: string | null;
  senderName: string | null;
  senderEmail: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
}

interface ModerationReportRow {
  id: string;
  gift_id: string;
  reporter_id: string;
  reason: string;
  status: ModerationStatus;
  action: ModerationAction | null;
  created_at: Date;
  resolved_at: Date | null;
  gift_status: string | null;
  gift_message: string | null;
  sender_id: string | null;
  sender_name: string | null;
  sender_email: string | null;
  reporter_name: string | null;
  reporter_email: string | null;
}

function rowToQueueItem(row: ModerationReportRow): ModerationQueueItem {
  return {
    id: row.id,
    giftId: row.gift_id,
    reporterId: row.reporter_id,
    reason: row.reason,
    status: row.status,
    action: row.action ?? undefined,
    createdAt: new Date(row.created_at),
    resolvedAt: row.resolved_at ? new Date(row.resolved_at) : undefined,
    giftStatus: row.gift_status,
    giftMessage: row.gift_message,
    senderId: row.sender_id,
    senderName: row.sender_name,
    senderEmail: row.sender_email,
    reporterName: row.reporter_name,
    reporterEmail: row.reporter_email,
  };
}

const QUEUE_SELECT = `
  SELECT
    r.id, r.gift_id, r.reporter_id, r.reason, r.status, r.action,
    r.created_at, r.resolved_at, g.status AS gift_status, g.message AS gift_message,
    g.sender_id, sender.display_name AS sender_name, sender.email AS sender_email,
    reporter.display_name AS reporter_name, reporter.email AS reporter_email
  FROM gift_reports r
  LEFT JOIN gifts g ON g.id = r.gift_id
  LEFT JOIN users sender ON sender.id = g.sender_id
  LEFT JOIN users reporter ON reporter.id = r.reporter_id`;

/**
 * Creates a report, returning the reporter's existing pending report for the
 * same gift when one already exists.
 */
export async function reportMessage(
  giftId: string,
  reporterId: string,
  reason: string
): Promise<MessageReport> {
  const id = `rpt-${randomUUID()}`;
  const safeReason = sanitizeMessage(reason) ?? reason;
  const result = await pool.query<{
    id: string;
    gift_id: string;
    reporter_id: string;
    reason: string;
    status: ModerationStatus;
    action: ModerationAction | null;
    created_at: Date;
    resolved_at: Date | null;
  }>(
    `INSERT INTO gift_reports (id, gift_id, reporter_id, reason)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (gift_id, reporter_id) WHERE status = 'pending'
     DO UPDATE SET reason = gift_reports.reason
     RETURNING id, gift_id, reporter_id, reason, status, action, created_at, resolved_at`,
    [id, giftId, reporterId, safeReason]
  );
  const row = result.rows[0];
  return {
    id: row.id,
    giftId: row.gift_id,
    reporterId: row.reporter_id,
    reason: row.reason,
    status: row.status,
    action: row.action ?? undefined,
    createdAt: new Date(row.created_at),
    resolvedAt: row.resolved_at ? new Date(row.resolved_at) : undefined,
  };
}

/** Returns the moderation queue newest-first, including resolved reports. */
export async function getModerationQueue(): Promise<ModerationQueueItem[]> {
  const result = await pool.query<ModerationReportRow>(
    `${QUEUE_SELECT} ORDER BY r.created_at DESC`
  );
  return result.rows.map(rowToQueueItem);
}

/** Resolves a pending report. Returns null when it was not found or resolved. */
export async function resolveReport(
  reportId: string,
  action: ModerationAction
): Promise<MessageReport | null> {
  const result = await pool.query<{
    id: string;
    gift_id: string;
    reporter_id: string;
    reason: string;
    status: ModerationStatus;
    action: ModerationAction;
    created_at: Date;
    resolved_at: Date;
  }>(
    `UPDATE gift_reports
     SET status = 'resolved', action = $2, resolved_at = NOW()
     WHERE id = $1 AND status = 'pending'
     RETURNING id, gift_id, reporter_id, reason, status, action, created_at, resolved_at`,
    [reportId, action]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    giftId: row.gift_id,
    reporterId: row.reporter_id,
    reason: row.reason,
    status: row.status,
    action: row.action,
    createdAt: new Date(row.created_at),
    resolvedAt: new Date(row.resolved_at),
  };
}

/** Returns the sender and gift context for a pending report. */
export async function getModerationReport(reportId: string): Promise<ModerationQueueItem | null> {
  const result = await pool.query<ModerationReportRow>(
    `${QUEUE_SELECT} WHERE r.id = $1 AND r.status = 'pending'`,
    [reportId]
  );
  return result.rows[0] ? rowToQueueItem(result.rows[0]) : null;
}

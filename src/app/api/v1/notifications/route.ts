/**
 * GET  /api/v1/notifications — returns paginated notifications for the authenticated user
 * PATCH /api/v1/notifications — marks notification(s) as read, or updates
 *                               per-category notification preferences
 *
 * Issue #153 — User notification center
 * Issue #699 — Notification preferences save path
 */

import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import pool, { readPool } from "@/lib/db";
import { authOptions } from "@/lib/auth";
import { updatePreferences } from "@/server/services/notification-preferences.service";
import { withErrorHandler, validateBody, validateQuery } from "@/server/middleware";
import { notificationsQuerySchema, updateNotificationsSchema } from "@/types/schemas";
import type { ApiResponse } from "@/types";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface Notification {
  id: string;
  user_id: string;
  type: string;
  message: string;
  read_at: string | null;
  created_at: string;
  metadata: Record<string, unknown>;
}

interface NotificationsResponse {
  notifications: Notification[];
  unreadCount: number;
  total: number;
}

// ─── GET ──────────────────────────────────────────────────────────────────────

export const GET = withErrorHandler(async (req: NextRequest) => {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const userId = (session.user as { id: string }).id;
  const query = validateQuery(req.nextUrl.searchParams, notificationsQuerySchema);
  if (!query.success) return query.response;
  const { limit, offset } = query.data;

  const [notificationsResult, unreadResult, totalResult] = await Promise.all([
    readPool.query<Notification>(
      `SELECT id, user_id, type, message, read_at, created_at, metadata
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    ),
    readPool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
      [userId]
    ),
    readPool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1`,
      [userId]
    ),
  ]);

  const unreadCount = parseInt(unreadResult.rows[0]?.count ?? "0", 10);
  const total = parseInt(totalResult.rows[0]?.count ?? "0", 10);

  return NextResponse.json<ApiResponse<NotificationsResponse>>({
    success: true,
    data: {
      notifications: notificationsResult.rows,
      unreadCount,
      total,
    },
  });
});

// ─── PATCH ────────────────────────────────────────────────────────────────────

export const PATCH = withErrorHandler(async (req: NextRequest) => {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const userId = (session.user as { id: string }).id;

  const parsed = await validateBody(req, updateNotificationsSchema);
  if (!parsed.success) return parsed.response;

  if ("preferences" in parsed.data) {
    // Security-category entries are ignored by the service (cannot be disabled)
    const prefs = await updatePreferences(userId, parsed.data.preferences, userId);
    return NextResponse.json<ApiResponse<{ preferences: typeof prefs.preferences }>>({
      success: true,
      data: { preferences: prefs.preferences },
    });
  }

  const now = new Date().toISOString();

  if ("all" in parsed.data) {
    // Mark all unread notifications as read for this user
    await pool.query(
      `UPDATE notifications SET read_at = $1 WHERE user_id = $2 AND read_at IS NULL`,
      [now, userId]
    );
  } else {
    // Mark specific notifications as read — only update rows owned by this user
    await pool.query(
      `UPDATE notifications SET read_at = $1
       WHERE user_id = $2 AND id = ANY($3::uuid[]) AND read_at IS NULL`,
      [now, userId, parsed.data.ids]
    );
  }

  // Return updated unread count
  const { rows } = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
    [userId]
  );
  const unreadCount = parseInt(rows[0]?.count ?? "0", 10);

  return NextResponse.json<ApiResponse<{ unreadCount: number }>>({
    success: true,
    data: { unreadCount },
  });
});

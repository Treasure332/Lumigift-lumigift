/**
 * PATCH /api/v1/notifications/:id — marks one notification as read
 *
 * Only rows owned by the authenticated user are updated; any other ID
 * returns 404 so ownership is not disclosed.
 *
 * Issue #699 — Notification centre
 */

import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import pool from "@/lib/db";
import { authOptions } from "@/lib/auth";
import { withErrorHandler } from "@/server/middleware";
import type { ApiResponse } from "@/types";

const idSchema = z.string().uuid();

export const PATCH = withErrorHandler(async (_req: NextRequest, context: unknown) => {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const userId = (session.user as { id: string }).id;
  const { params } = context as { params: { id: string } };

  const parsedId = idSchema.safeParse(params.id);
  if (!parsedId.success) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Invalid notification ID" },
      { status: 400 }
    );
  }

  const { rowCount } = await pool.query(
    `UPDATE notifications SET read_at = NOW()
     WHERE id = $1 AND user_id = $2 AND read_at IS NULL`,
    [parsedId.data, userId]
  );

  if (rowCount === 0) {
    // Either not found / not owned, or already read. Distinguish the two so
    // clients can tell a stale ID from an idempotent re-mark.
    const { rows } = await pool.query<{ read_at: string | null }>(
      `SELECT read_at FROM notifications WHERE id = $1 AND user_id = $2`,
      [parsedId.data, userId]
    );
    if (rows.length === 0) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Notification not found" },
        { status: 404 }
      );
    }
  }

  const { rows } = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
    [userId]
  );
  const unreadCount = parseInt(rows[0]?.count ?? "0", 10);

  return NextResponse.json<ApiResponse<{ id: string; unreadCount: number }>>({
    success: true,
    data: { id: parsedId.data, unreadCount },
  });
});

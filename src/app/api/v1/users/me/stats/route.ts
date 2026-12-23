import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { readPool } from "@/lib/db";
import { setPrivateNoStore } from "@/lib/cache";
import { withAuth, withErrorHandler } from "@/server/middleware";
import type { ApiResponse } from "@/types";

interface UserStats {
  giftsSent: number;
  totalUsdcGifted: string;
  memberSince: string;
}

export const GET = withErrorHandler(
  withAuth(async () => {
    const session = await getServerSession(authOptions);
    const userId = (session!.user as { id: string }).id;

    const result = await readPool.query<{
      giftsSent: number;
      totalUsdcGifted: string;
      memberSince: Date;
    }>(
      `SELECT
         COUNT(g.id)::int AS "giftsSent",
         COALESCE(SUM(g.amount_usdc::numeric), 0)::text AS "totalUsdcGifted",
         u.created_at AS "memberSince"
       FROM users u
       LEFT JOIN gifts g
         ON g.sender_id = u.id
        AND g.deleted_at IS NULL
        AND g.status IN ('funded', 'locked', 'unlocked', 'claimed')
       WHERE u.id = $1
         AND u.deleted_at IS NULL
       GROUP BY u.created_at`,
      [userId]
    );

    const row = result.rows[0];
    if (!row) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "User not found", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    return setPrivateNoStore(
      NextResponse.json<ApiResponse<UserStats>>({
        success: true,
        data: {
          giftsSent: row.giftsSent,
          totalUsdcGifted: row.totalUsdcGifted,
          memberSince: new Date(row.memberSince).toISOString(),
        },
      })
    );
  })
);

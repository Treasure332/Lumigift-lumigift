/**
 * GET /api/v1/transactions
 *
 * Returns a paginated transaction history (gifts sent + associated payments)
 * for the authenticated user.
 *
 * Query params:
 *   cursor — opaque pagination cursor from a previous response's `nextCursor`
 *   limit  — items per page (default: 25, max: 100)
 *   status — optional filter by gift status
 *
 * Response includes `nextCursor` (null when there are no further pages) and
 * `hasMore`. Cursor-based (keyset) pagination avoids the OFFSET cost blowup
 * that a plain page-number scheme hits for users with long transaction
 * history (issue #511).
 *
 * Issue #150 — Transaction history & downloadable receipts.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { withAuth, withErrorHandler, validateQuery } from "@/server/middleware";
import { setPrivateNoStore } from "@/lib/cache";
import {
  getTransactionHistoryByCursor,
  type CursorTransactionPage,
} from "@/server/services/transaction-history.service";
import { transactionsQuerySchema } from "@/types/schemas";
import type { ApiResponse } from "@/types";

export const GET = withErrorHandler(
  withAuth(async (req: NextRequest) => {
    const session = await getServerSession(authOptions);
    const userId = (session!.user as { id: string }).id;

    const query = validateQuery(req.nextUrl.searchParams, transactionsQuerySchema);
    if (!query.success) return query.response;

    const result = await getTransactionHistoryByCursor(userId, query.data);

    // User-specific transaction data must never be cached in shared caches
    return setPrivateNoStore(
      NextResponse.json<ApiResponse<CursorTransactionPage>>({ success: true, data: result })
    );
  })
);

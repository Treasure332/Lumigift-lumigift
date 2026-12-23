/**
 * DELETE /api/v1/admin/explore/:id
 *
 * Admin moderation endpoint (Issue #702).
 * Removes a gift card from the public explore page by setting isPublic=false.
 * Requires admin role.
 */

import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import { removeGiftFromExplore } from "@/server/services/gift.service";
import { logAdminAction } from "@/server/services/admin-gift.service";
import type { ApiResponse } from "@/types";

export const DELETE = withErrorHandler(
  async (req: NextRequest, { params }: { params: { id: string } }) => {
    const auth = await requireAdmin();
    if (auth instanceof NextResponse) return auth;

    const removed = await removeGiftFromExplore(params.id);

    if (!removed) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Gift not found." },
        { status: 404 }
      );
    }

    logAdminAction(auth.userId, "remove_from_explore", params.id);

    return NextResponse.json<ApiResponse<{ removed: true }>>({
      success: true,
      data: { removed: true },
    });
  }
);

import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, rateLimit, validateQuery } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import { adminListGifts, type AdminGiftPage } from "@/server/services/admin-gift.service";
import { createAuditLog } from "@/server/services/audit.service";
import { adminGiftsQuerySchema } from "@/types/schemas";
import type { ApiResponse, GiftStatus } from "@/types";

export const GET = withErrorHandler(async (req: NextRequest) => {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;

  // Rate-limit: 60 requests per minute per admin
  if (!rateLimit(`admin:${auth.userId}`, 60, 60_000)) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Too many requests", code: "RATE_LIMITED" },
      { status: 429 }
    );
  }

  const query = validateQuery(req.nextUrl.searchParams, adminGiftsQuerySchema);
  if (!query.success) return query.response;
  const filters = {
    ...query.data,
    status: query.data.status as GiftStatus | undefined,
    limit: query.data.pageSize,
  };

  const result = adminListGifts(filters);

  await createAuditLog({
    actor: auth.userId,
    action: "list_gifts",
    resourceType: "gift",
    resourceId: "all",
    metadata: {
      search: filters.search ?? null,
      status: filters.status ?? null,
      from: filters.from ?? null,
      to: filters.to ?? null,
      cursor: filters.cursor ?? null,
      page: filters.page ?? null,
      pageSize: filters.pageSize,
      includeDeleted: filters.includeDeleted,
    },
  });

  return NextResponse.json<ApiResponse<AdminGiftPage>>({ success: true, data: result });
});

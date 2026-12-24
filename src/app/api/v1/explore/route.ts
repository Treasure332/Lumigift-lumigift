/**
 * GET /api/v1/explore
 *
 * Returns a paginated list of public gift cards for the explore page (Issue #702).
 * No PII (phone, email, real name, amount) is included in the response.
 *
 * Query parameters:
 *   cursor  — ID of the last seen card (cursor-based pagination)
 *   limit   — Page size (default 20, max 50)
 */

import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, validateQuery } from "@/server/middleware";
import { getPublicGifts, type PublicGiftPage } from "@/server/services/gift.service";
import { exploreQuerySchema } from "@/types/schemas";
import type { ApiResponse } from "@/types";

export const GET = withErrorHandler(async (req: NextRequest) => {
  const query = validateQuery(req.nextUrl.searchParams, exploreQuerySchema);
  if (!query.success) return query.response;
  const { cursor, limit } = query.data;

  const page = await getPublicGifts(cursor, limit);

  return NextResponse.json<ApiResponse<PublicGiftPage>>({ success: true, data: page });
});

import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, rateLimit } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import {
  adminListGifts,
  logAdminAction,
  type AdminGiftPage,
} from "@/server/services/admin-gift.service";
import { listRecentStellarEvents } from "@/server/services/event-indexer.service";
import type { ApiResponse, GiftStatus } from "@/types";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

/**
 * Parse a search param as a finite positive integer.
 * Returns `undefined` when the param is absent or invalid.
 */
function parsePositiveInt(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    return undefined;
  }
  return parsed;
}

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

  const { searchParams } = req.nextUrl;

  const page = parsePositiveInt(searchParams.get("page"));
  const requestedPageSize = parsePositiveInt(searchParams.get("pageSize"));
  const pageSize = Math.min(requestedPageSize ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  const cursor = searchParams.get("cursor") || undefined;
  const includeDeleted = searchParams.get("includeDeleted") === "true";
  const includeEvents = searchParams.get("includeEvents") === "true";

  const result = adminListGifts({
    search: searchParams.get("search") ?? undefined,
    status: (searchParams.get("status") as GiftStatus) ?? undefined,
    from: searchParams.get("from") ?? undefined,
    to: searchParams.get("to") ?? undefined,
    cursor,
    page,
    pageSize,
    limit: pageSize,
    includeDeleted,
  });

  logAdminAction(auth.userId, "list_gifts", "all");

  if (!includeEvents) {
    return NextResponse.json<ApiResponse<AdminGiftPage>>({ success: true, data: result });
  }

  // Expose indexed Stellar events for the listed gifts (paginated, admin-only).
  const giftIds = (result.items ?? [])
    .map((gift) => gift.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);

  const events = await listRecentStellarEvents({
    giftIds,
    limit: pageSize,
    cursor: searchParams.get("eventsCursor") || undefined,
  });

  return NextResponse.json<
    ApiResponse<AdminGiftPage & { events: typeof events }>
  >({ success: true, data: { ...result, events } });
});

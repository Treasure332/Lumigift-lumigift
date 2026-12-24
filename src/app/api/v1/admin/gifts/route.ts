import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, rateLimit, validateQuery } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import { adminListGifts, type AdminGiftPage } from "@/server/services/admin-gift.service";
import { createAuditLog } from "@/server/services/audit.service";
import { adminGiftsQuerySchema } from "@/types/schemas";
import type { ApiResponse, GiftStatus } from "@/types";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

/**
 * Statuses accepted by the admin gifts `status` filter, including the
 * `scheduler_failed` dead-letter state used by the unlock/expiry schedulers.
 */
const ALLOWED_STATUSES: readonly GiftStatus[] = [
  "pending",
  "locked",
  "unlocked",
  "expired",
  "cancelled",
  "scheduler_failed",
];

/**
 * Parse a search param as a supported gift status.
 * Returns `undefined` when the param is absent or not a known status.
 */
function parseStatus(value: string | null): GiftStatus | undefined {
  if (value === null || value.trim() === "") return undefined;
  const normalized = value.trim() as GiftStatus;
  return ALLOWED_STATUSES.includes(normalized) ? normalized : undefined;
}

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

  const query = validateQuery(req.nextUrl.searchParams, adminGiftsQuerySchema);
  if (!query.success) return query.response;
  const filters = {
    search: searchParams.get("search") ?? undefined,
    status: parseStatus(searchParams.get("status")),
    from: searchParams.get("from") ?? undefined,
    to: searchParams.get("to") ?? undefined,
    cursor,
    page,
    pageSize,
    limit: pageSize,
    includeDeleted,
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

import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { createGiftSchema, giftFilterSchema } from "@/types/schemas";
import {
  createGift,
  getGiftsBySenderPaginated,
  getGiftsBySenderPage,
} from "@/server/services/gift.service";
import { searchGiftsBySender } from "@/server/services/gift-search.service";
import { decodeGiftCursor, encodeGiftCursor } from "@/server/services/gift-cursor";
import { withErrorHandler, withCsrf, withBodySizeLimit } from "@/server/middleware";
import { normalizePhone } from "@/lib/phone";
import {
  checkIdempotencyKey,
  storeIdempotencyResponse,
  IDEMPOTENCY_KEY_HEADER,
} from "@/server/idempotency";
import { getGiftAmountLimits, checkGiftAmountLimit } from "@/server/config/gift-limits";
import type { ApiResponse, Gift } from "@/types";
import type { GiftPage, GiftPageOffset } from "@/server/services/gift.service";

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;
const IDEMPOTENCY_REPLAYED_HEADER = "Idempotency-Replayed";

export const GET = withErrorHandler(async (req: NextRequest) => {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Unauthorized", code: "UNAUTHORIZED" },
      { status: 401 }
    );
  }
  const userId = (session.user as { id: string }).id;
  const { searchParams } = req.nextUrl;

  const filterResult = giftFilterSchema.safeParse({
    status: searchParams.get("status") ?? undefined,
    from: searchParams.get("from") ?? undefined,
    to: searchParams.get("to") ?? undefined,
    q: searchParams.get("search") ?? searchParams.get("q") ?? undefined,
  });
  if (!filterResult.success) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Invalid gift filters", code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }
  const filters = filterResult.data;

  // Offset-based pagination (page + limit)
  if (searchParams.has("page") || searchParams.has("limit")) {
    const page = Math.max(
      1,
      parseInt(searchParams.get("page") ?? String(DEFAULT_PAGE), 10) || DEFAULT_PAGE
    );
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, parseInt(searchParams.get("limit") ?? String(DEFAULT_LIMIT), 10) || DEFAULT_LIMIT)
    );
    const result = await getGiftsBySenderPage(userId, page, limit, filters);
    return NextResponse.json<ApiResponse<GiftPageOffset>>({ success: true, data: result });
  }

  // Cursor pagination uses a signed, sender-bound snapshot position.
  const cursorToken = searchParams.get("cursor");
  const cursor = cursorToken ? decodeGiftCursor(cursorToken, userId) : null;
  if (cursorToken && !cursor) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Invalid gift cursor", code: "VALIDATION_ERROR" },
      { status: 400 }
    );
  }

  const pageSize = Math.min(
    MAX_LIMIT,
    Math.max(1, parseInt(searchParams.get("pageSize") ?? "10", 10) || 10)
  );

  // Full-text search via pg_trgm GIN index, scoped to the authenticated sender.
  const query = filters.q?.trim();
  if (query) {
    const searchPage = await searchGiftsBySender(userId, query, cursor, pageSize, {
      status: filters.status,
      from: filters.from,
      to: filters.to,
    });
    return NextResponse.json<ApiResponse<GiftPage>>({
      success: true,
      data: {
        gifts: searchPage.gifts,
        total: searchPage.total,
        nextCursor: searchPage.nextCursor ? encodeGiftCursor(userId, searchPage.nextCursor) : null,
      },
    });
  }

  const page = await getGiftsBySenderPaginated(userId, cursor, pageSize, filters);
  return NextResponse.json<ApiResponse<GiftPage>>({
    success: true,
    data: {
      gifts: page.gifts,
      total: page.total,
      nextCursor: page.nextCursor ? encodeGiftCursor(userId, page.nextCursor) : null,
    },
  });
});

export const POST = withErrorHandler(
  withBodySizeLimit(64 * 1024)(
    withCsrf(async (req: NextRequest) => {
      const session = await getServerSession(authOptions);
      if (!session?.user) {
        return NextResponse.json<ApiResponse<never>>(
          { success: false, error: "Unauthorized" },
          { status: 401 }
        );
      }

      const validation = await validateBody(req, createGiftSchema);
      if (!validation.success) return validation.response;
      const parsed = validation;

      const normalizedRecipientPhone = normalizePhone(parsed.data.recipientPhone);
      if (!normalizedRecipientPhone) {
        return NextResponse.json<ApiResponse<never>>(
          {
            success: false,
            error: "Invalid recipient phone number. Please provide a valid Nigerian phone number.",
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }
      parsed.data.recipientPhone = normalizedRecipientPhone;

      const userId = (session.user as { id: string }).id;
      const idempotencyKey = req.headers.get(IDEMPOTENCY_KEY_HEADER);

      // ── Idempotency check ─────────────────────────────────────────────────────
      const idempotencyResult = await checkIdempotencyKey(idempotencyKey, userId, parsed.data);

      if (idempotencyResult.type === "missing") {
        return NextResponse.json<ApiResponse<never>>(
          {
            success: false,
            error: "Idempotency-Key header is required",
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }

      if (idempotencyResult.type === "invalid") {
        return NextResponse.json<ApiResponse<never>>(
          {
            success: false,
            error: "Idempotency-Key must be a valid UUID v4",
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }

      if (idempotencyResult.type === "conflict") {
        return NextResponse.json<ApiResponse<never>>(
          {
            success: false,
            error: "Idempotency key already used with a different payload",
            code: "IDEMPOTENCY_CONFLICT",
          },
          { status: 409 }
        );
      }

      if (idempotencyResult.type === "replay") {
        // Return the original response body — gift was already created.
        // Duplicate requests within the TTL window return 200 with the cached payload.
        return NextResponse.json(idempotencyResult.body, {
          status: 200,
          headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" },
        });
      }
      // ─────────────────────────────────────────────────────────────────────────

      // ── Regulatory amount cap ─────────────────────────────────────────────────
      const amountLimit = checkGiftAmountLimit(parsed.data.amount, getGiftAmountLimits());
      if (!amountLimit.allowed) {
        return NextResponse.json<ApiResponse<never>>(
          {
            success: false,
            error: amountLimit.message,
            code: "REGULATORY_LIMIT_EXCEEDED",
          },
          { status: 422 }
        );
      }
      // ─────────────────────────────────────────────────────────────────────────

      const { gift, paymentUrl, clientSecret } = await createGift(
        userId,
        parsed.data,
        parsed.data.recipientIsRegistered
      );

      const responseBody: ApiResponse<{ gift: Gift; paymentUrl: string; clientSecret?: string }> = {
        success: true,
        data: { gift, paymentUrl, clientSecret },
      };

      await storeIdempotencyResponse(
        idempotencyResult.redisKey,
        idempotencyResult.payloadHash,
        201,
        responseBody
      );

      return NextResponse.json(responseBody, { status: 201 });
    })
  )
);

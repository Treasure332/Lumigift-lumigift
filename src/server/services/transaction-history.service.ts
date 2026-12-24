/**
 * Transaction history service — issue #150
 *
 * Provides paginated transaction history and structured receipt data for gifts.
 * Queries the PostgreSQL database via the existing pool from @/lib/db.
 */
import { readPool } from "@/lib/db";
import { AppError, ERROR_CODES } from "@/server/errors";
import { decodeGiftCursor, encodeGiftCursor } from "@/server/services/gift-cursor";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TransactionRecord {
  giftId: string;
  amount: number;
  provider: string;
  stellarTxHash: string | null;
  status: string;
  createdAt: Date;
}

export interface TransactionPage {
  items: TransactionRecord[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface CursorTransactionPage {
  items: TransactionRecord[];
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

export interface TransactionFilters {
  page?: number;
  limit?: number;
  status?: string;
}

export interface CursorTransactionFilters {
  cursor?: string;
  limit?: number;
  status?: string;
}

export interface ReceiptData {
  giftId: string;
  amountNgn: number;
  amountUsdc: string;
  provider: string;
  providerReference: string;
  stellarTxHash: string | null;
  status: string;
  senderName: string;
  recipientName: string;
  createdAt: Date;
  completedAt: Date | null;
}

// ─── Constants ────────────────────────────────────────────────────────────────
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

const DEFAULT_CURSOR_LIMIT = 25;
const MAX_CURSOR_LIMIT = 100;

// ─── Service functions ────────────────────────────────────────────────────────

/**
 * Returns a paginated list of transactions (gifts sent + payments) for a user.
 *
 * @param userId  - UUID of the authenticated sender.
 * @param filters - Optional pagination and status filters.
 * @returns A {@link TransactionPage} with items and pagination metadata.
 */
export async function getTransactionHistory(
  userId: string,
  filters: TransactionFilters = {}
): Promise<TransactionPage> {
  const page = Math.max(1, filters.page ?? DEFAULT_PAGE);
  const limit = Math.min(MAX_LIMIT, Math.max(1, filters.limit ?? DEFAULT_LIMIT));
  const offset = (page - 1) * limit;

  // A null status disables the filter, so the SQL text stays constant.
  const status = filters.status || null;

  const dataQuery = `
    SELECT
      g.id           AS "giftId",
      p.amount_ngn   AS amount,
      p.provider,
      g.stellar_tx_hash AS "stellarTxHash",
      g.status,
      g.created_at   AS "createdAt"
    FROM gifts g
    LEFT JOIN payments p ON p.gift_id = g.id
    WHERE g.sender_id = $1
      AND ($2::text IS NULL OR g.status = $2::text)
    ORDER BY g.created_at DESC
    LIMIT $3 OFFSET $4
  `;

  const countQuery = `
    SELECT COUNT(*) AS total
    FROM gifts g
    WHERE g.sender_id = $1
      AND ($2::text IS NULL OR g.status = $2::text)
  `;

  const [dataResult, countResult] = await Promise.all([
    readPool.query<{
      giftId: string;
      amount: number;
      provider: string;
      stellarTxHash: string | null;
      status: string;
      createdAt: Date;
    }>(dataQuery, [userId, status, limit, offset]),
    readPool.query<{ total: string }>(countQuery, [userId, status]),
  ]);

  const total = parseInt(countResult.rows[0]?.total ?? "0", 10);

  const items: TransactionRecord[] = dataResult.rows.map((row) => ({
    giftId: row.giftId,
    amount: row.amount ?? 0,
    provider: row.provider ?? "unknown",
    stellarTxHash: row.stellarTxHash ?? null,
    status: row.status,
    createdAt: row.createdAt,
  }));

  return {
    items,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

/**
 * Returns a cursor-paginated transaction history for a user (issues #511, #648).
 *
 * Uses keyset pagination on `(created_at, id)` instead of OFFSET so query
 * cost stays flat as users accumulate transaction history, instead of
 * degrading linearly with page depth. Cursors are encoded/decoded with the
 * shared `gift-cursor.ts` helpers and bound to the requesting sender.
 *
 * @param userId  - UUID of the authenticated sender.
 * @param filters - Optional cursor, limit (max 100, default 25) and status filter.
 * @throws {AppError} BAD_REQUEST if the supplied cursor is malformed or belongs to another user.
 */
export async function getTransactionHistoryByCursor(
  userId: string,
  filters: CursorTransactionFilters = {}
): Promise<CursorTransactionPage> {
  const limit = Math.min(MAX_CURSOR_LIMIT, Math.max(1, filters.limit ?? DEFAULT_CURSOR_LIMIT));

  const params: (string | number)[] = [userId];
  let statusClause = "";
  if (filters.status) {
    params.push(filters.status);
    statusClause = `AND g.status = $${params.length}`;
  }

  let cursorClause = "";
  if (filters.cursor) {
    const decoded = decodeGiftCursor(filters.cursor);
    if (!decoded) {
      throw new AppError(ERROR_CODES.BAD_REQUEST, "Invalid cursor", 400);
    }
    if (decoded.senderId && decoded.senderId !== userId) {
      throw new AppError(ERROR_CODES.BAD_REQUEST, "Invalid cursor", 400);
    }
    params.push(decoded.createdAt, decoded.giftId);
    // Strict keyset predicate: rows strictly after the cursor position,
    // ordered by created_at DESC, id DESC (tie-breaker for equal timestamps).
    cursorClause = `AND (g.created_at, g.id) < ($${params.length - 1}::timestamptz, $${params.length})`;
  }

  // Fetch one extra row to determine hasMore without a second COUNT query.
  // Keyset predicate: rows strictly after the cursor position, ordered by
  // created_at DESC, id DESC (id is the tie-breaker for equal timestamps).
  const dataQuery = `
    SELECT
      g.id           AS "giftId",
      p.amount_ngn   AS amount,
      p.provider,
      g.stellar_tx_hash AS "stellarTxHash",
      g.status,
      g.created_at   AS "createdAt"
    FROM gifts g
    LEFT JOIN payments p ON p.gift_id = g.id
    WHERE g.sender_id = $1
      ${statusClause}
      ${cursorClause}
    ORDER BY g.created_at DESC, g.id DESC
    LIMIT $${params.length + 1}
  `;

  const result = await readPool.query<{
    giftId: string;
    amount: number;
    provider: string;
    stellarTxHash: string | null;
    status: string;
    createdAt: Date;
  }>(dataQuery, [...params, limit + 1]);

  const hasMore = result.rows.length > limit;
  const rows = hasMore ? result.rows.slice(0, limit) : result.rows;

  const items: TransactionRecord[] = rows.map((row) => ({
    giftId: row.giftId,
    amount: row.amount ?? 0,
    provider: row.provider ?? "unknown",
    stellarTxHash: row.stellarTxHash ?? null,
    status: row.status,
    createdAt: row.createdAt,
  }));

  // The extra (limit + 1)th row marks the start of the next page; the cursor
  // points at it so the next request resumes exactly there with no gap/overlap.
  const nextRow = hasMore ? result.rows[limit] : undefined;
  const nextCursor = nextRow
    ? encodeGiftCursor({
        createdAt: new Date(nextRow.createdAt).toISOString(),
        giftId: nextRow.giftId,
        senderId: userId,
        snapshotAt: new Date().toISOString(),
      })
    : null;

  return { items, nextCursor, hasMore, limit };
}

/**
 * Generates structured receipt data for a specific gift.
 *
 * Only the gift sender may request a receipt.  Throws a FORBIDDEN {@link AppError}
 * if `userId` does not match the gift's `sender_id`.
 *
 * @param giftId - UUID of the gift.
 * @param userId - UUID of the requesting user (must be the sender).
 * @returns A {@link ReceiptData} object with all billing and chain details.
 * @throws {AppError} FORBIDDEN if the caller is neither the sender nor the recipient.
 * @throws {AppError} NOT_FOUND if the gift does not exist.
 */
export async function generateReceiptData(giftId: string, userId: string): Promise<ReceiptData> {
  const result = await readPool.query<{
    giftId: string;
    amountNgn: number;
    amountUsdc: string;
    provider: string;
    providerReference: string;
    stellarTxHash: string | null;
    status: string;
    senderName: string;
    recipientName: string;
    createdAt: Date;
    completedAt: Date | null;
    senderId: string;
    recipientPhoneHash: string | null;
  }>(
    `SELECT
       g.id                       AS "giftId",
       g.amount_ngn               AS "amountNgn",
       g.amount_usdc              AS "amountUsdc",
       COALESCE(p.provider, '')   AS provider,
       COALESCE(p.provider_reference, '') AS "providerReference",
       g.stellar_tx_hash          AS "stellarTxHash",
       g.status,
       COALESCE(su.display_name, '') AS "senderName",
       g.recipient_name           AS "recipientName",
       g.created_at               AS "createdAt",
       g.updated_at               AS "completedAt",
       g.sender_id                AS "senderId",
       g.recipient_phone_hash     AS "recipientPhoneHash"
     FROM gifts g
     LEFT JOIN payments p ON p.gift_id = g.id
     LEFT JOIN users su ON su.id = g.sender_id
     WHERE g.id = $1
     LIMIT 1`,
    [giftId]
  );

  const row = result.rows[0];

  if (!row) {
    throw new AppError(ERROR_CODES.GIFT_NOT_FOUND, "Gift not found", 404);
  }

  const isSender = row.senderId === userId;
  const isRecipient = !!userPhoneHash && row.recipientPhoneHash === userPhoneHash;
  if (!isSender && !isRecipient) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Forbidden", 403);
  }

  // Only show completedAt when the gift reached a terminal state
  const terminalStatuses = new Set(["claimed", "expired", "cancelled"]);
  const completedAt = terminalStatuses.has(row.status) ? row.completedAt : null;

  return {
    giftId: row.giftId,
    amountNgn: row.amountNgn,
    amountUsdc: row.amountUsdc,
    provider: row.provider,
    providerReference: row.providerReference,
    stellarTxHash: row.stellarTxHash,
    status: row.status,
    senderName: row.senderName,
    recipientName: row.recipientName,
    createdAt: row.createdAt,
    completedAt,
  };
}

/**
 * Gift message search service — issue #375 / #653
 *
 * Uses PostgreSQL trigram similarity (`pg_trgm`) on `gifts.message` (and the
 * recipient name where available) so queries hit the GIN index created in
 * `migrations/0009_gift_message_fts.sql` and results are ranked by similarity.
 *
 * The legacy `tsvector` helper is kept for backwards compatibility, but the
 * `q` search path uses index-friendly `%` / `ILIKE` operators.
 */
import pool from "@/lib/db";

export interface GiftSearchResult {
  id: string;
  message: string | null;
  recipient_name?: string | null;
  rank: number;
  created_at?: string | Date;
}

export interface GiftSearchPage {
  results: GiftSearchResult[];
  nextCursor: string | null;
}

export interface GiftSearchOptions {
  /** Max rows to return (capped at 100). */
  limit?: number;
  /** Opaque cursor returned by a previous call (`nextCursor`). */
  cursor?: string | null;
}

/**
 * Converts free-form user input into a safe `to_tsquery` expression:
 * each word becomes a prefix term, joined with AND.
 */
export function toTsQuery(input: string): string {
  return input
    .split(/\s+/)
    .map((term) => term.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean)
    .map((term) => `${term}:*`)
    .join(" & ");
}

/**
 * Escapes LIKE/ILIKE wildcards so user input cannot broaden the match.
 */
function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Cursor encoding: base64 of `<rank>|<id>` so pagination is stable and
 * deterministic when similarity scores tie.
 */
function encodeCursor(rank: number, id: string): string {
  return Buffer.from(`${rank}|${id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { rank: number; id: string } | null {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const sep = raw.lastIndexOf("|");
    if (sep === -1) return null;
    const rank = Number(raw.slice(0, sep));
    const id = raw.slice(sep + 1);
    if (!Number.isFinite(rank) || !id) return null;
    return { rank, id };
  } catch {
    return null;
  }
}

/**
 * Searches gifts for a sender using pg_trgm similarity, ordered by relevance.
 *
 * Scoped strictly to `sender_id` so users can never see another user's gifts.
 * Uses the GIN trigram index (`%` operator) plus an ILIKE fallback for short
 * queries that fall below the trigram threshold.
 *
 * @param senderId - UUID of the gift sender.
 * @param query - Raw search text.
 * @param limit - Max rows to return (capped at 100).
 */
export async function searchGiftMessages(
  senderId: string,
  query: string,
  limit = 20
): Promise<GiftSearchResult[]> {
  const page = await searchGiftMessagesPage(senderId, query, { limit });
  return page.results;
}

/**
 * Paginated variant of {@link searchGiftMessages}.
 *
 * Returns the matching gifts ranked by similarity score plus an opaque
 * `nextCursor` (null when there are no more pages).
 */
export async function searchGiftMessagesPage(
  senderId: string,
  query: string,
  options: GiftSearchOptions = {}
): Promise<GiftSearchPage> {
  const trimmed = (query ?? "").trim();
  if (!trimmed) return { results: [], nextCursor: null };

  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
  const pattern = `%${escapeLike(trimmed)}%`;
  const cursor = options.cursor ? decodeCursor(options.cursor) : null;

  // Fetch one extra row to determine whether a next page exists.
  const fetchLimit = limit + 1;

  const params: unknown[] = [senderId, trimmed, pattern, fetchLimit];
  let cursorClause = "";
  if (cursor) {
    params.push(cursor.rank, cursor.id);
    cursorClause =
      "AND (GREATEST(similarity(COALESCE(message, ''), $2), " +
      "similarity(COALESCE(recipient_name, ''), $2)) < $5 " +
      "OR (GREATEST(similarity(COALESCE(message, ''), $2), " +
      "similarity(COALESCE(recipient_name, ''), $2)) = $5 AND id < $6)) ";
  }

  const sql =
    "SELECT id, message, recipient_name, created_at, " +
    "GREATEST(similarity(COALESCE(message, ''), $2), " +
    "similarity(COALESCE(recipient_name, ''), $2)) AS rank " +
    "FROM gifts " +
    "WHERE sender_id = $1 " +
    "AND (message % $2 OR recipient_name % $2 " +
    "OR message ILIKE $3 OR recipient_name ILIKE $3) " +
    cursorClause +
    "ORDER BY rank DESC, id DESC " +
    "LIMIT $4";

  const result = await pool.query<GiftSearchResult>(sql, params);

  const rows = result.rows;
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor(Number(last.rank), last.id) : null;

  return { results: pageRows, nextCursor };
}
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>
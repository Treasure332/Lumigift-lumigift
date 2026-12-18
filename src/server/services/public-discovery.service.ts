import { readPool } from "@/lib/db";
import type { PublicDiscoveryItem } from "@/types";

export interface PublicDiscoveryFilters {
  minAmount: number;
  maxAmount: number;
  occasion?: string;
  page: number;
  pageSize: number;
}

interface PublicDiscoveryRow {
  item_type: "gift" | "wishlist";
  item_id: string;
  amount_ngn: number | string;
  unlock_at: Date;
  theme_id: string | null;
}

export interface PublicDiscoveryPage {
  items: PublicDiscoveryItem[];
  nextPage: number | null;
}

/** Lists only opted-in gifts and open wishlists using a PII-free projection. */
export async function listPublicDiscoveryItems(
  filters: PublicDiscoveryFilters
): Promise<PublicDiscoveryPage> {
  const offset = (filters.page - 1) * filters.pageSize;
  const result = await readPool.query<PublicDiscoveryRow>(
    `SELECT item_type, item_id, amount_ngn, unlock_at, theme_id
     FROM (
       SELECT
         'gift'::text AS item_type,
         g.id::text AS item_id,
         g.amount_ngn,
         g.unlock_at,
         g.theme_id,
         g.created_at
       FROM gifts g
       WHERE g.is_public = TRUE
         AND g.deleted_at IS NULL
         AND g.status IN ('funded', 'locked', 'unlocked')
       UNION ALL
       SELECT
         'wishlist'::text AS item_type,
         w.slug AS item_id,
         w.target_amount_ngn AS amount_ngn,
         w.unlock_at,
         NULL::text AS theme_id,
         w.created_at
       FROM wishlists w
       WHERE w.status = 'open'
     ) discoveries
     WHERE amount_ngn >= $1
       AND amount_ngn <= $2
       AND ($3::text IS NULL OR theme_id = $3)
     ORDER BY created_at DESC, item_id DESC
     LIMIT $4 OFFSET $5`,
    [filters.minAmount, filters.maxAmount, filters.occasion ?? null, filters.pageSize + 1, offset]
  );

  const hasNextPage = result.rows.length > filters.pageSize;
  const rows = result.rows.slice(0, filters.pageSize);
  const items = rows.map((row): PublicDiscoveryItem => {
    if (row.item_type === "gift") {
      return {
        type: "gift",
        amountNgn: Number(row.amount_ngn),
        unlockAt: new Date(row.unlock_at).toISOString(),
        themeId: row.theme_id,
      };
    }
    return {
      type: "wishlist",
      slug: row.item_id,
      targetAmountNgn: Number(row.amount_ngn),
      unlockAt: new Date(row.unlock_at).toISOString(),
    };
  });

  return { items, nextPage: hasNextPage ? filters.page + 1 : null };
}

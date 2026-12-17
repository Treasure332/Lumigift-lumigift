import { randomUUID } from "crypto";
import pool, { readPool } from "@/lib/db";
import { getRedisClient } from "@/lib/redis";
import { stripHtmlTags } from "@/lib/sanitize";
import { AppError, ERROR_CODES } from "@/server/errors";
import {
  GIFT_OCCASION_TYPES,
  type AdminGiftTemplate,
  type CreateGiftTemplateInput,
  type GiftOccasionType,
  type GiftTemplate,
  type UpdateGiftTemplateInput,
} from "@/lib/giftTemplates";

interface GiftTemplateRow {
  id: string;
  occasion_type: GiftOccasionType;
  occasion: string;
  emoji: string;
  suggested_message: string;
  is_archived: boolean;
  created_at: Date;
  updated_at: Date;
}

const TEMPLATE_COLUMNS =
  "id, occasion_type, occasion, emoji, suggested_message, is_archived, created_at, updated_at";

function toTemplate(row: GiftTemplateRow): GiftTemplate {
  return {
    id: row.id,
    occasionType: row.occasion_type,
    occasion: row.occasion,
    emoji: row.emoji,
    suggestedMessage: row.suggested_message,
  };
}

function toAdminTemplate(row: GiftTemplateRow): AdminGiftTemplate {
  return {
    ...toTemplate(row),
    isArchived: row.is_archived,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listGiftTemplates(occasionType?: GiftOccasionType): Promise<GiftTemplate[]> {
  const filter = occasionType ? "AND occasion_type = $1" : "";
  const values = occasionType ? [occasionType] : [];
  const { rows } = await readPool.query<GiftTemplateRow>(
    `SELECT ${TEMPLATE_COLUMNS}
       FROM gift_message_templates
      WHERE NOT is_archived ${filter}
      ORDER BY sort_order, occasion_type, id`,
    values
  );
  return rows.map(toTemplate);
}

export async function listGiftTemplatesForAdmin(
  includeArchived: boolean
): Promise<AdminGiftTemplate[]> {
  const { rows } = await readPool.query<GiftTemplateRow>(
    `SELECT ${TEMPLATE_COLUMNS}
       FROM gift_message_templates
      ${includeArchived ? "" : "WHERE NOT is_archived"}
      ORDER BY occasion_type, sort_order, id`
  );
  return rows.map(toAdminTemplate);
}

export async function createGiftTemplate(
  input: CreateGiftTemplateInput
): Promise<AdminGiftTemplate> {
  const suggestedMessage = sanitizeTemplateMessage(input.suggestedMessage);
  const { rows } = await pool.query<GiftTemplateRow>(
    `INSERT INTO gift_message_templates
       (id, occasion_type, occasion, emoji, suggested_message)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${TEMPLATE_COLUMNS}`,
    [randomUUID(), input.occasionType, input.occasion, input.emoji, suggestedMessage]
  );
  await invalidateGiftTemplateCache();
  return toAdminTemplate(rows[0]);
}

export async function updateGiftTemplate(
  id: string,
  input: UpdateGiftTemplateInput
): Promise<AdminGiftTemplate | null> {
  const suggestedMessage =
    input.suggestedMessage === undefined ? null : sanitizeTemplateMessage(input.suggestedMessage);
  const { rows } = await pool.query<GiftTemplateRow>(
    `UPDATE gift_message_templates
        SET occasion_type = COALESCE($2, occasion_type),
            occasion = COALESCE($3, occasion),
            emoji = COALESCE($4, emoji),
            suggested_message = COALESCE($5, suggested_message),
            is_archived = COALESCE($6, is_archived),
            updated_at = NOW()
      WHERE id = $1
      RETURNING ${TEMPLATE_COLUMNS}`,
    [
      id,
      input.occasionType ?? null,
      input.occasion ?? null,
      input.emoji ?? null,
      suggestedMessage,
      input.isArchived ?? null,
    ]
  );
  if (!rows[0]) return null;
  await invalidateGiftTemplateCache();
  return toAdminTemplate(rows[0]);
}

export async function archiveGiftTemplate(id: string): Promise<AdminGiftTemplate | null> {
  const { rows } = await pool.query<GiftTemplateRow>(
    `UPDATE gift_message_templates
        SET is_archived = TRUE, updated_at = NOW()
      WHERE id = $1
      RETURNING ${TEMPLATE_COLUMNS}`,
    [id]
  );
  if (!rows[0]) return null;
  await invalidateGiftTemplateCache();
  return toAdminTemplate(rows[0]);
}

function sanitizeTemplateMessage(message: string): string {
  const sanitized = stripHtmlTags(message)?.trim() ?? "";
  if (!sanitized) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "Template message must contain text after removing HTML",
      400
    );
  }
  return sanitized;
}

async function invalidateGiftTemplateCache(): Promise<void> {
  const keys = [
    "gift:templates:all",
    ...GIFT_OCCASION_TYPES.map((occasionType) => `gift:templates:${occasionType}`),
  ];
  try {
    const redis = await getRedisClient();
    await redis.del(keys);
  } catch (error) {
    console.error("[gift-templates] Failed to invalidate public template cache", error);
  }
}

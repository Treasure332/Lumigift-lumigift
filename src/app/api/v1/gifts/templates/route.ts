/**
 * GET /api/v1/gifts/templates
 *
 * Returns active, curated gift message templates. Pass `occasionType` to
 * filter the marketplace (for example, `?occasionType=birthday`).
 */
import { NextRequest } from "next/server";
import { cachedJsonResponse } from "@/lib/cache";
import { GIFT_OCCASION_TYPES, type GiftOccasionType, type GiftTemplate } from "@/lib/giftTemplates";
import { withErrorHandler, AppError, ERROR_CODES } from "@/server/middleware";
import { listGiftTemplates } from "@/server/services/gift-template.service";
import type { ApiResponse } from "@/types";

export type GiftTemplateTheme =
  "birthday" | "anniversary" | "holiday" | "graduation" | "valentine" | "newyear" | "generic";

export interface PublicGiftTemplate extends GiftTemplate {
  theme: GiftTemplateTheme;
  label: string;
  description: string;
  accentColor: string;
  printable: boolean;
  downloadable: boolean;
}

const THEME_BY_OCCASION: Record<GiftOccasionType, GiftTemplateTheme> = {
  anniversary: "anniversary",
  birthday: "birthday",
  christmas: "holiday",
  eid: "holiday",
  graduation: "graduation",
  housewarming: "generic",
  new_baby: "generic",
  thank_you: "generic",
  valentines: "valentine",
  wedding: "anniversary",
};

const ACCENT_BY_OCCASION: Record<GiftOccasionType, string> = {
  anniversary: "#E91E63",
  birthday: "#FF6B6B",
  christmas: "#2ECC71",
  eid: "#2ECC71",
  graduation: "#3498DB",
  housewarming: "#6C5CE7",
  new_baby: "#6C5CE7",
  thank_you: "#F1C40F",
  valentines: "#FF4757",
  wedding: "#E91E63",
};

const TEMPLATE_CACHE_TTL_SEC = 60;
const TEMPLATE_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=300";

export const GET = withErrorHandler(async (req: NextRequest) => {
  const requestedType = new URL(req.url).searchParams.get("occasionType");
  const occasionType =
    requestedType === null ? undefined : GIFT_OCCASION_TYPES.find((type) => type === requestedType);
  if (requestedType !== null && !occasionType) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `occasionType must be one of: ${GIFT_OCCASION_TYPES.join(", ")}`,
      400
    );
  }

  return cachedJsonResponse<PublicGiftTemplate[]>(
    `gift:templates:${occasionType ?? "all"}`,
    TEMPLATE_CACHE_TTL_SEC,
    TEMPLATE_CACHE_CONTROL,
    async () => {
      const templates = await listGiftTemplates(occasionType);
      return templates.map((template) => ({
        ...template,
        theme: THEME_BY_OCCASION[template.occasionType],
        label: template.occasion,
        description: `A curated message for ${template.occasion.toLowerCase()} gifts.`,
        accentColor: ACCENT_BY_OCCASION[template.occasionType],
        printable: true,
        downloadable: true,
      }));
    }
  );
});

export type TemplatesResponse = ApiResponse<PublicGiftTemplate[]>;

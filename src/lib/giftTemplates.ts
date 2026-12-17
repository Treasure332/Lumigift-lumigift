import { z } from "zod";

export const GIFT_OCCASION_TYPES = [
  "anniversary",
  "birthday",
  "christmas",
  "eid",
  "graduation",
  "housewarming",
  "new_baby",
  "thank_you",
  "valentines",
  "wedding",
] as const;

export type GiftOccasionType = (typeof GIFT_OCCASION_TYPES)[number];

export interface GiftTemplate {
  id: string;
  occasionType: GiftOccasionType;
  occasion: string;
  emoji: string;
  suggestedMessage: string;
}

export interface AdminGiftTemplate extends GiftTemplate {
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

export const createGiftTemplateSchema = z.strictObject({
  occasionType: z.enum(GIFT_OCCASION_TYPES),
  occasion: z.string().trim().min(1).max(60),
  emoji: z.string().trim().min(1).max(16),
  suggestedMessage: z.string().trim().min(1).max(500),
});

export const updateGiftTemplateSchema = createGiftTemplateSchema
  .partial()
  .extend({ isArchived: z.boolean().optional() })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Provide at least one field to update",
  });

export type CreateGiftTemplateInput = z.infer<typeof createGiftTemplateSchema>;
export type UpdateGiftTemplateInput = z.infer<typeof updateGiftTemplateSchema>;

export const BLANK_TEMPLATE: GiftTemplate = {
  id: "blank",
  occasionType: "birthday",
  occasion: "Custom",
  emoji: "🎁",
  suggestedMessage: "",
};

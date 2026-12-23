import { z } from "zod";
import { GIFT_THEME_IDS } from "@/lib/giftThemes";
import { OCCASION_IDS } from "@/lib/giftTemplates";
import { normalizePhone } from "@/lib/phone";
import { formatNGN } from "@/lib/currency";

/**
 * Validates and normalises any E.164 phone number (+[country code][number]).
 * Nigerian local formats (08xx, 234xx) are also accepted.
 * Updated for issue #469: broadened from Nigerian-only to international E.164.
 */
const e164Phone = z.string().transform((val, ctx) => {
  const normalized = normalizePhone(val);
  if (!normalized) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Enter a valid phone number in E.164 format (e.g. +2348012345678)",
    });
    return z.NEVER;
  }
  return normalized;
});

export const GIFT_MESSAGE_MAX_LENGTH = 500;

export const createGiftSchema = z.strictObject({
  recipientPhone: e164Phone,
  recipientName: z.string().min(2, "Name must be at least 2 characters"),
  amountNgn: z
    .number()
    .int("Gift amount must be a whole number of Naira")
    .min(
      parseInt(process.env.GIFT_MIN_AMOUNT_NGN ?? "500", 10),
      `Minimum gift amount is ${formatNGN(parseInt(process.env.GIFT_MIN_AMOUNT_NGN ?? "500", 10))}`
    )
    .max(
      parseInt(process.env.GIFT_MAX_AMOUNT_NGN ?? "5000000", 10),
      `Maximum gift amount is ${formatNGN(parseInt(process.env.GIFT_MAX_AMOUNT_NGN ?? "5000000", 10))}`
    ),
  message: z
    .string()
    .max(GIFT_MESSAGE_MAX_LENGTH, `Message cannot exceed ${GIFT_MESSAGE_MAX_LENGTH} characters`)
    .optional(),
  unlockAt: z
    .string()
    .datetime()
    .refine((val) => new Date(val) > new Date(), "Unlock date must be in the future"),
  paymentProvider: z.enum(["paystack", "stripe"]),
  /** Only used for Stripe; Paystack is always NGN. Defaults to USD for Stripe. */
  currency: z.enum(["usd", "gbp", "eur"]).optional(),
  recipientIsRegistered: z.boolean().default(false),
  recipientEmail: z.string().email("Enter a valid email address").optional(),
  themeId: z.enum(GIFT_THEME_IDS).optional(),
  occasion: z.enum(OCCASION_IDS).optional(),
});

export const verifyOtpSchema = z.strictObject({
  phone: e164Phone,
  otp: z.string().length(6, "OTP must be 6 digits"),
});

export const sendOtpSchema = z.strictObject({ phone: e164Phone });

export const registerSchema = z.strictObject({
  phone: e164Phone,
  displayName: z.string().trim().min(2, "Name must be at least 2 characters"),
  invitationToken: z.string().trim().optional(),
  referralCode: z.string().trim().optional(),
});

export const reportLoginSchema = z.strictObject({
  userId: z.string().min(1, "User ID is required"),
  fingerprint: z.string().min(1, "Fingerprint is required"),
});

export const claimGiftSchema = z.strictObject({
  giftId: z.string().uuid(),
  recipientStellarKey: z.string().length(56, "Invalid Stellar public key"),
});

/**
 * Claim-via-invitation payload (issue #723). The gift is addressed by the
 * signed invitation token in the URL, so the body only carries the OTP that
 * proves ownership of the recipient phone and the payout Stellar key.
 */
export const invitationClaimSchema = z.object({
  otp: z.string().length(6, "OTP must be 6 digits"),
  recipientStellarKey: z.string().length(56, "Invalid Stellar public key"),
});

export const claimGiftRequestSchema = claimGiftSchema.omit({ giftId: true });

const GIFT_STATUSES = [
  "draft",
  "pending_payment",
  "funded",
  "locked",
  "unlocked",
  "claimed",
  "expired",
  "cancelled",
] as const;

/** Query params for GET /api/v1/gifts search and filtering. */
export const giftFilterSchema = z
  .object({
    status: z.enum(GIFT_STATUSES).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    q: z.string().trim().min(1).max(100).optional(),
  })
  .refine((f) => !f.from || !f.to || f.from <= f.to, {
    message: "`from` must be before `to`",
    path: ["from"],
  });

export type GiftFilters = z.infer<typeof giftFilterSchema>;
export type CreateGiftInput = z.infer<typeof createGiftSchema>;
export type CreateGiftFormInput = z.input<typeof createGiftSchema>;
export type VerifyOtpInput = z.infer<typeof verifyOtpSchema>;
export type ClaimGiftInput = z.infer<typeof claimGiftSchema>;
export type InvitationClaimInput = z.infer<typeof invitationClaimSchema>;

// ─── Occasions (issue #341) ─────────────────────────────────────────────────────

export const createOccasionSchema = z.strictObject({
  contactName: z.string().trim().min(1, "Contact name is required").max(60),
  label: z.string().trim().min(1, "Occasion is required").max(60),
  occasionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
});

export const updateOccasionSchema = z.strictObject({
  remindersEnabled: z.boolean(),
});

// ─── Gift reactions (issue #343) ────────────────────────────────────────────────

export const ALLOWED_REACTIONS = ["❤️", "😍", "🎉", "🙏", "😂", "🥹"] as const;

export const giftReactionSchema = z.strictObject({
  emoji: z.enum(ALLOWED_REACTIONS),
  message: z.string().max(280, "Message cannot exceed 280 characters").optional(),
});

export type CreateOccasionInput = z.infer<typeof createOccasionSchema>;
export type GiftReactionInput = z.infer<typeof giftReactionSchema>;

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

// ─── API request bodies (issue #705) ────────────────────────────────────────────

const requiredText = (message: string) => z.string({ message }).trim().min(1, message);

const confirmationCode = z
  .string({ message: "Enter the 6-digit confirmation code" })
  .regex(/^\d{6}$/, "Enter the 6-digit confirmation code");

export const giftGracePeriodSchema = z.object({
  graceDays: z
    .number({ message: "graceDays must be a non-negative integer" })
    .int("graceDays must be a non-negative integer")
    .min(0, "graceDays must be a non-negative integer"),
});

export const resolveReportSchema = z.object({
  reportId: requiredText("reportId is required"),
  action: z.enum(["approved", "removed"], {
    message: "action must be one of: approved, removed",
  }),
});

export const supportMessageSchema = z.object({ body: requiredText("body is required") });

export const reassignSupportCaseSchema = z.object({
  agentId: requiredText("agentId is required"),
});

export const createSupportCaseSchema = z.object({
  giftId: requiredText("giftId must be a non-empty string").optional(),
  reason: requiredText("reason is required"),
  details: z.string().trim().optional(),
});

export const reportGiftSchema = z.object({ reason: requiredText("reason is required") });

export const stripePaymentSchema = z.object({ giftId: requiredText("giftId is required") });

export const webauthnLoginOptionsSchema = z.object({ phone: e164Phone });

/** Only the fields we rely on are checked; the WebAuthn library verifies the rest. */
export const webauthnLoginVerifySchema = z.object({
  phone: e164Phone,
  response: z.object({ id: requiredText("response.id is required") }).passthrough(),
});

const PASSKEY_REGISTRATION_ERROR = "Passkey registration failed. Please try again.";

export const webauthnRegisterVerifySchema = z
  .object({
    id: z.string({ message: PASSKEY_REGISTRATION_ERROR }),
    phoneOtpToken: z
      .string({ message: PASSKEY_REGISTRATION_ERROR })
      .min(1, PASSKEY_REGISTRATION_ERROR),
  })
  .passthrough();

export const cancelDeletionSchema = z.object({
  token: z
    .string({ message: "Invalid or expired cancellation token" })
    .uuid("Invalid or expired cancellation token"),
});

/** Shared by data export and account deletion, which both need a fresh OTP. */
export const confirmOtpSchema = z.object({ confirmOtp: confirmationCode });

export const updateUserPreferencesSchema = z
  .object({ theme: z.enum(["dark", "light"]).optional() })
  .strict()
  .refine((v) => v.theme !== undefined, { message: "No updatable preferences provided" });

export const updateNotificationsSchema = z.union([
  z.object({ ids: z.array(z.string().uuid()).min(1) }),
  z.object({ all: z.literal(true) }),
  z.object({
    preferences: z
      .array(
        z.object({
          channel: z.enum(["sms", "email", "push"]),
          category: z.enum(["security", "lifecycle", "marketing"]),
          enabled: z.boolean(),
        })
      )
      .min(1),
  }),
]);

// ─── API query parameters (issue #705) ──────────────────────────────────────────

/** Page size: must be a positive integer; values above `max` are clamped. */
const pageSizeParam = (defaultValue: number, max: number) =>
  z.coerce
    .number()
    .int()
    .min(1)
    .default(defaultValue)
    .transform((n) => Math.min(n, max));

const offsetParam = z.coerce.number().int().min(0).default(0);

const dateParam = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), "Must be a valid date")
  .optional();

const isOrderedRange = (q: { from?: string; to?: string }) =>
  !q.from || !q.to || Date.parse(q.from) <= Date.parse(q.to);
const rangeError = { message: "`from` must be before `to`", path: ["from"] };

export const notificationsQuerySchema = z.object({
  limit: pageSizeParam(20, 100),
  offset: offsetParam,
});

export const adminReferralsQuerySchema = z.object({
  limit: pageSizeParam(50, 100),
  offset: offsetParam,
});

export const exploreQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: pageSizeParam(20, 50),
});

export const transactionsQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: pageSizeParam(25, 100),
  status: z.string().optional(),
});

export const adminGiftsQuerySchema = z
  .object({
    search: z.string().optional(),
    status: z.string().optional(),
    from: dateParam,
    to: dateParam,
    cursor: z.string().optional(),
    page: z.coerce.number().int().min(1).optional(),
    pageSize: pageSizeParam(25, 100),
    includeDeleted: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
  })
  .refine(isOrderedRange, rangeError);

export const auditLogExportQuerySchema = z
  .object({ format: z.enum(["csv", "json"]).default("csv"), from: dateParam, to: dateParam })
  .refine(isOrderedRange, rangeError);

export const exchangeRateQuoteQuerySchema = z.object({
  amountNgn: z.coerce
    .number({ message: "amountNgn must be a positive number" })
    .finite("amountNgn must be a positive number")
    .positive("amountNgn must be a positive number"),
});

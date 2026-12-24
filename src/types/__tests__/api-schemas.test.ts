import type { ZodTypeAny } from "zod";
import * as s from "../schemas";

const UUID = "3f2b8c1e-5d4a-4b6f-9c7d-1a2b3c4d5e6f";
const PHONE = "+2348012345678";

/** [name, schema, valid input, invalid inputs] */
const cases: [string, ZodTypeAny, unknown, unknown[]][] = [
  [
    "giftGracePeriod",
    s.giftGracePeriodSchema,
    { graceDays: 0 },
    [{}, { graceDays: -1 }, { graceDays: 1.5 }],
  ],
  [
    "resolveReport",
    s.resolveReportSchema,
    { reportId: "r1", action: "approved" },
    [
      { reportId: " ", action: "approved" },
      { reportId: "r1", action: "nope" },
    ],
  ],
  ["supportMessage", s.supportMessageSchema, { body: "hi" }, [{}, { body: "  " }]],
  ["reassignSupportCase", s.reassignSupportCaseSchema, { agentId: "a1" }, [{}, { agentId: 4 }]],
  [
    "createSupportCase",
    s.createSupportCaseSchema,
    { reason: "lost" },
    [{}, { reason: "lost", giftId: "" }],
  ],
  ["reportGift", s.reportGiftSchema, { reason: "spam" }, [{}, { reason: " " }]],
  ["stripePayment", s.stripePaymentSchema, { giftId: UUID, amountNgn: 5000 }, [{}, { giftId: 1 }]],
  ["webauthnLoginOptions", s.webauthnLoginOptionsSchema, { phone: PHONE }, [{}, { phone: "abc" }]],
  [
    "webauthnLoginVerify",
    s.webauthnLoginVerifySchema,
    { phone: PHONE, response: { id: "c" } },
    [{ phone: PHONE }, { phone: PHONE, response: {} }],
  ],
  [
    "webauthnRegisterVerify",
    s.webauthnRegisterVerifySchema,
    { id: "c", phoneOtpToken: "t" },
    [{ id: "c" }, { id: "c", phoneOtpToken: "" }],
  ],
  ["cancelDeletion", s.cancelDeletionSchema, { token: UUID }, [{}, { token: "x" }]],
  ["confirmOtp", s.confirmOtpSchema, { confirmOtp: "123456" }, [{}, { confirmOtp: "12345" }]],
  [
    "updateUserPreferences",
    s.updateUserPreferencesSchema,
    { theme: "dark" },
    [{}, { theme: "blue" }],
  ],
  [
    "updateNotifications",
    s.updateNotificationsSchema,
    { ids: [UUID] },
    [{ ids: [] }, { all: false }],
  ],
  [
    "notificationsQuery",
    s.notificationsQuerySchema,
    { limit: "5" },
    [{ limit: "0" }, { offset: "-1" }],
  ],
  ["adminReferralsQuery", s.adminReferralsQuerySchema, {}, [{ limit: "abc" }, { offset: "-1" }]],
  ["exploreQuery", s.exploreQuerySchema, { limit: "10" }, [{ limit: "abc" }, { limit: "-2" }]],
  [
    "transactionsQuery",
    s.transactionsQuerySchema,
    { status: "claimed" },
    [{ limit: "0" }, { limit: "x" }],
  ],
  [
    "adminGiftsQuery",
    s.adminGiftsQuerySchema,
    { from: "2026-01-01", to: "2026-02-01" },
    [{ from: "nope" }, { from: "2026-02-01", to: "2026-01-01" }],
  ],
  [
    "auditLogExportQuery",
    s.auditLogExportQuerySchema,
    { format: "json" },
    [{ format: "xml" }, { to: "nope" }],
  ],
  [
    "exchangeRateQuoteQuery",
    s.exchangeRateQuoteQuerySchema,
    { amountNgn: "5000" },
    [{}, { amountNgn: "-1" }],
  ],
];

describe.each(cases)("%s schema", (_name, schema, valid, invalid) => {
  it("accepts valid input", () => {
    expect(schema.safeParse(valid).success).toBe(true);
  });

  it.each(invalid.map((input) => [JSON.stringify(input), input]))("rejects %s", (_label, input) => {
    expect(schema.safeParse(input).success).toBe(false);
  });
});

it("clamps oversized page sizes and applies defaults", () => {
  expect(s.notificationsQuerySchema.parse({ limit: "9999" })).toEqual({ limit: 100, offset: 0 });
});

it("preserves extra WebAuthn credential fields", () => {
  const body = { id: "c", phoneOtpToken: "t", rawId: "raw" };
  expect(s.webauthnRegisterVerifySchema.parse(body)).toEqual(body);
});

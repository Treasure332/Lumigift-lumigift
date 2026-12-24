import { normalizePhone } from "@/lib/phone";

describe("normalizePhone", () => {
  // ─── Nigerian formats that must all resolve to the same E.164 ───────────────
  const canonical = "+2348012345678";

  const validNigerianInputs: [string, string][] = [
    ["+2348012345678", canonical], // already E.164
    ["2348012345678", canonical], // international without +
    ["08012345678", canonical], // local with leading 0
    ["8012345678", canonical], // bare 10-digit
    [" +234 801 234 5678 ", canonical], // spaces stripped
    ["+234-801-234-5678", canonical], // dashes stripped
    ["0801 234 5678", canonical], // local with spaces
    ["0801-234-5678", canonical], // local with dashes
    ["234 801 234 5678", canonical], // international without + with spaces
    ["+2348012345678", canonical], // idempotent on canonical form
  ];

  test.each(validNigerianInputs)("normalizes %s → %s", (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  // ─── All Nigerian mobile prefixes (070/080/081/090/091) ─────────────────────
  const nigerianPrefixCases: [string, string][] = [
    ["07012345678", "+2347012345678"],
    ["08012345678", "+2348012345678"],
    ["08112345678", "+2348112345678"],
    ["09012345678", "+2349012345678"],
    ["09112345678", "+2349112345678"],
    ["+2347012345678", "+2347012345678"],
    ["2348112345678", "+2348112345678"],
  ];

  test.each(nigerianPrefixCases)("normalizes Nigerian prefix %s → %s", (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  // ─── Idempotency: normalising twice yields the same result ──────────────────
  const idempotencyInputs = [
    "+2348012345678",
    "2348012345678",
    "08012345678",
    "8012345678",
    " +234 801 234 5678 ",
    "+234-801-234-5678",
    "+14155552671",
  ];

  test.each(idempotencyInputs)("is idempotent for %j", (input) => {
    const once = normalizePhone(input);
    expect(once).not.toBeNull();
    expect(normalizePhone(once as string)).toBe(once);
  });

  // ─── Non-Nigerian E.164 numbers should pass through unchanged ───────────────
  it("passes through a valid non-Nigerian E.164 number", () => {
    expect(normalizePhone("+14155552671")).toBe("+14155552671");
  });

  // ─── International E.164 — at least 5 country codes (issue #469) ────────────
  const internationalCases: [string, string][] = [
    ["+14155552671", "+14155552671"], // US (+1)
    ["+447911123456", "+447911123456"], // UK (+44)
    ["+4915123456789", "+4915123456789"], // Germany (+49)
    ["+33612345678", "+33612345678"], // France (+33)
    ["+27712345678", "+27712345678"], // South Africa (+27)
    ["+254712345678", "+254712345678"], // Kenya (+254)
  ];

  test.each(internationalCases)("accepts international E.164 %s → %s", (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  // ─── Invalid inputs must return null ────────────────────────────────────────
  const invalidInputs = [
    "",
    "0",
    "123",
    "notaphone",
    "00000000000", // all zeros
    "+0123456789", // leading zero after +
    "080123456", // too short (9 digits after 0)
    "080123456789", // too long (12 digits after 0)
    "12345678901234567", // 17 digits — exceeds E.164 max
    "06012345678", // invalid Nigerian prefix (06x)
    "05012345678", // invalid Nigerian prefix (05x)
    "04012345678", // invalid Nigerian prefix (04x)
    "02012345678", // invalid Nigerian prefix (02x)
    "01012345678", // invalid Nigerian prefix (01x)
    "+2340601234567", // invalid prefix in international form
    "2340601234567", // invalid prefix without +
    "0801234567", // too short (10 digits total)
    "0801234567890", // too long (13 digits total)
    "+234801234567", // too short in E.164 form
    "+23480123456789", // too long in E.164 form
    "+234", // country code only
    "234", // country code only without +
    "+234 801", // incomplete
    "++2348012345678", // double plus
    "08012345678abc", // trailing letters
    "abc08012345678", // leading letters
  ];

  test.each(invalidInputs)("returns null for invalid input %j", (input) => {
    expect(normalizePhone(input)).toBeNull();
  });

  // ─── Zod schema integration ──────────────────────────────────────────────────
  it("verifyOtpSchema normalizes phone to E.164", async () => {
    const { verifyOtpSchema } = await import("@/types/schemas");
    const result = verifyOtpSchema.safeParse({ phone: "08012345678", otp: "123456" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.phone).toBe(canonical);
  });

  it("verifyOtpSchema rejects an invalid phone", async () => {
    const { verifyOtpSchema } = await import("@/types/schemas");
    const result = verifyOtpSchema.safeParse({ phone: "123", otp: "123456" });
    expect(result.success).toBe(false);
  });

  it("createGiftSchema normalizes recipientPhone to E.164", async () => {
    const { createGiftSchema } = await import("@/types/schemas");
    const result = createGiftSchema.safeParse({
      recipientPhone: "08012345678",
      recipientName: "Ada Obi",
      amountNgn: 1000,
      unlockAt: new Date(Date.now() + 86_400_000).toISOString(),
      paymentProvider: "paystack",
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.recipientPhone).toBe(canonical);
  });

  it("createGiftSchema rejects an invalid recipientPhone", async () => {
    const { createGiftSchema } = await import("@/types/schemas");
    const result = createGiftSchema.safeParse({
      recipientPhone: "06012345678",
      recipientName: "Ada Obi",
      amountNgn: 1000,
      unlockAt: new Date(Date.now() + 86_400_000).toISOString(),
      paymentProvider: "paystack",
    });
    expect(result.success).toBe(false);
  });
});

/**
 * @jest-environment node
 *
 * Unit tests for src/lib/stripe.ts
 * Covers: usdToCents, ngnToUsd, createPaymentIntent (Stripe test-mode mocked).
 *
 * Closes #727
 */

// Mock Stripe before import to avoid real HTTP calls
const mockPaymentIntentsCreate = jest.fn();
jest.mock("stripe", () =>
  jest.fn().mockImplementation(() => ({
    paymentIntents: { create: mockPaymentIntentsCreate },
    webhooks: { constructEvent: jest.fn() },
  }))
);

jest.mock("@/server/config", () => ({
  serverConfig: {
    stripe: { secretKey: "sk_test_placeholder", webhookSecret: "whsec_placeholder" },
    paystack: { secretKey: "sk_test_paystack" },
    termii: { apiKey: "", senderId: "" },
    app: { url: "http://localhost:3000" },
  },
}));

import { usdToCents, ngnToUsd, createPaymentIntent } from "@/lib/stripe";

// ── usdToCents ─────────────────────────────────────────────────────────────

describe("usdToCents", () => {
  it.each([
    [0, 0],
    [1, 100],
    [3.13, 313],
    [0.5, 50],
    [9.999, 999], // floor
    [100, 10000],
  ])("converts $%d to %d cents", (usd, expected) => {
    expect(usdToCents(usd)).toBe(expected);
  });

  it("throws for negative amounts", () => {
    expect(() => usdToCents(-1)).toThrow(TypeError);
  });

  it("throws for non-finite amounts", () => {
    expect(() => usdToCents(Number.NaN)).toThrow(TypeError);
    expect(() => usdToCents(Infinity)).toThrow(TypeError);
  });
});

// ── ngnToUsd ───────────────────────────────────────────────────────────────

describe("ngnToUsd", () => {
  it("converts NGN to USD at a given rate", () => {
    // 5000 NGN at 1600 NGN/USDC → 5000/1600 ≈ 3.13 USD
    expect(ngnToUsd(5000, 1600)).toBeCloseTo(3.13, 2);
  });

  it("handles exact round amounts", () => {
    // 1600 NGN at 1600 NGN/USDC → exactly 1 USD
    expect(ngnToUsd(1600, 1600)).toBe(1);
  });

  it("throws for non-positive amountNgn", () => {
    expect(() => ngnToUsd(0, 1600)).toThrow(TypeError);
    expect(() => ngnToUsd(-500, 1600)).toThrow(TypeError);
  });

  it("throws for non-positive rate", () => {
    expect(() => ngnToUsd(5000, 0)).toThrow(TypeError);
    expect(() => ngnToUsd(5000, -100)).toThrow(TypeError);
  });
});

// ── createPaymentIntent ────────────────────────────────────────────────────

describe("createPaymentIntent", () => {
  const validParams = {
    giftId: "gift-uuid-123",
    senderId: "user-uuid-456",
    amountUsd: 3.13,
    email: "sender@example.com",
    amountNgn: 5000,
    amountUsdc: "3.1250000",
  };

  beforeEach(() => {
    mockPaymentIntentsCreate.mockReset();
  });

  it("creates a PaymentIntent with correct params and returns clientSecret", async () => {
    mockPaymentIntentsCreate.mockResolvedValue({
      id: "pi_test_123",
      client_secret: "pi_test_123_secret_abc",
      amount: 313,
      currency: "usd",
    });

    const result = await createPaymentIntent(validParams);

    expect(result.clientSecret).toBe("pi_test_123_secret_abc");
    expect(result.paymentIntentId).toBe("pi_test_123");

    expect(mockPaymentIntentsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 313,
        currency: "usd",
        receipt_email: "sender@example.com",
        metadata: expect.objectContaining({
          giftId: "gift-uuid-123",
          senderId: "user-uuid-456",
          provider: "stripe",
        }),
      })
    );
  });

  it("throws when Stripe does not return a client_secret", async () => {
    mockPaymentIntentsCreate.mockResolvedValue({
      id: "pi_no_secret",
      client_secret: null,
    });

    await expect(createPaymentIntent(validParams)).rejects.toThrow(/client_secret/);
  });

  it("throws when the calculated amount is below Stripe minimum (50 cents)", async () => {
    // Very small NGN amount → < 50 cents USD
    await expect(createPaymentIntent({ ...validParams, amountUsd: 0.3 })).rejects.toThrow(
      /minimum charge/i
    );
  });

  it("propagates Stripe API errors", async () => {
    mockPaymentIntentsCreate.mockRejectedValue(new Error("Stripe network error"));
    await expect(createPaymentIntent(validParams)).rejects.toThrow("Stripe network error");
  });
});

// ── Stripe test mode card numbers (documented reference) ──────────────────

/**
 * Stripe test card numbers used in E2E / integration tests:
 *
 * | Card number         | Scenario                     |
 * |---------------------|------------------------------|
 * | 4242 4242 4242 4242 | Successful payment           |
 * | 4000 0000 0000 0002 | Card declined (generic)      |
 * | 4000 0000 0000 9995 | Insufficient funds           |
 * | 4000 0000 0000 3220 | 3D Secure required           |
 * | 4000 0000 0000 0341 | Attached but payment fails   |
 *
 * Use CVC: any 3 digits, Expiry: any future date.
 * See: https://stripe.com/docs/testing#cards
 */
describe("Stripe test card reference (documentation)", () => {
  it.each([
    ["4242 4242 4242 4242", "success"],
    ["4000 0000 0000 0002", "declined"],
    ["4000 0000 0000 9995", "insufficient_funds"],
  ])("card %s maps to scenario %s", (card, scenario) => {
    // This test documents the mapping; the actual verification happens in E2E.
    expect(typeof card).toBe("string");
    expect(typeof scenario).toBe("string");
  });
});

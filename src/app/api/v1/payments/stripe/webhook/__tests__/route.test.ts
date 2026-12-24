/**
 * @jest-environment node
 *
 * Unit tests for POST /api/v1/payments/stripe/webhook
 * Covers: payment success, payment failure, refund, missing secret, bad sig.
 *
 * Closes #727
 */

// mockConstructEvent must be defined before jest.mock hoisting
const mockConstructEvent = jest.fn();
const mockUpdateGiftStatus = jest.fn();
const mockCreateAuditLog = jest.fn();

jest.mock("stripe", () =>
  jest.fn().mockImplementation(() => ({
    webhooks: { constructEvent: mockConstructEvent },
    paymentIntents: {
      create: jest.fn(),
    },
  }))
);

jest.mock("@/server/services/gift.service", () => ({
  updateGiftStatus: mockUpdateGiftStatus,
}));

jest.mock("@/server/services/audit.service", () => ({
  createAuditLog: mockCreateAuditLog,
}));

// Mock the stripe lib so the route uses the same mocked instance.
jest.mock("@/lib/stripe", () => ({
  getStripeClient: jest.fn().mockReturnValue({
    webhooks: { constructEvent: mockConstructEvent },
  }),
  createPaymentIntent: jest.fn(),
  ngnToUsd: jest.fn(),
  usdToCents: jest.fn(),
}));

import { NextRequest } from "next/server";

let POST: (req: NextRequest) => Promise<Response>;

beforeAll(async () => {
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";
  process.env.STRIPE_SECRET_KEY = "sk_test_key";

  await new Promise<void>((resolve) => {
    jest.isolateModules(async () => {
      const mod = await import("../route");
      POST = mod.POST;
      resolve();
    });
  });
});

afterAll(() => {
  delete process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.STRIPE_SECRET_KEY;
});

function makeRequest(body: string, sig: string | null) {
  return new NextRequest("http://localhost/api/v1/payments/stripe/webhook", {
    method: "POST",
    body,
    headers: sig ? { "stripe-signature": sig } : {},
  });
}

describe("POST /api/v1/payments/stripe/webhook", () => {
  beforeEach(() => {
    mockConstructEvent.mockReset();
    mockUpdateGiftStatus.mockReset();
    mockCreateAuditLog.mockReset();
  });

  // ── Signature / secret guards ──────────────────────────────────────────────

  it("returns 400 when Stripe-Signature header is missing", async () => {
    const res = await POST(makeRequest("{}", null));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/Missing Stripe-Signature/i);
  });

  it("returns 400 when signature is invalid", async () => {
    mockConstructEvent.mockImplementation(() => {
      throw new Error("No signatures found matching the expected signature");
    });
    const res = await POST(makeRequest("{}", "t=123,v1=badsig"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/signature verification failed/i);
  });

  // ── payment_intent.succeeded (payment success path) ───────────────────────

  it("transitions gift to 'locked' on payment_intent.succeeded", async () => {
    mockUpdateGiftStatus.mockResolvedValue({ id: "gift-123", status: "locked" });
    mockCreateAuditLog.mockResolvedValue("audit-id-1");

    mockConstructEvent.mockReturnValue({
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_test_123",
          amount: 313,
          currency: "usd",
          metadata: {
            giftId: "gift-123",
            senderId: "user-456",
            amountNgn: "5000",
            amountUsdc: "3.1250000",
            provider: "stripe",
          },
        },
      },
    });

    const res = await POST(makeRequest("{}", "t=1,v1=valid"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.received).toBe(true);

    expect(mockUpdateGiftStatus).toHaveBeenCalledWith("gift-123", "locked");
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "payment_received",
        giftId: "gift-123",
        userId: "user-456",
        metadata: expect.objectContaining({ provider: "stripe" }),
      })
    );
  });

  it("returns 200 without updating status when payment_intent.succeeded has no giftId", async () => {
    mockConstructEvent.mockReturnValue({
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_no_meta", metadata: {} } },
    });

    const res = await POST(makeRequest("{}", "t=1,v1=valid"));
    expect(res.status).toBe(200);
    expect(mockUpdateGiftStatus).not.toHaveBeenCalled();
  });

  // ── payment_intent.payment_failed (payment failure path) ──────────────────

  it("transitions gift to 'cancelled' on payment_intent.payment_failed", async () => {
    mockUpdateGiftStatus.mockResolvedValue({ id: "gift-789", status: "cancelled" });
    mockCreateAuditLog.mockResolvedValue("audit-id-2");

    mockConstructEvent.mockReturnValue({
      type: "payment_intent.payment_failed",
      data: {
        object: {
          id: "pi_failed_456",
          metadata: { giftId: "gift-789", senderId: "user-456" },
          last_payment_error: { message: "Your card was declined." },
        },
      },
    });

    const res = await POST(makeRequest("{}", "t=1,v1=valid"));
    expect(res.status).toBe(200);

    expect(mockUpdateGiftStatus).toHaveBeenCalledWith("gift-789", "cancelled");
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "payment_failed",
        giftId: "gift-789",
        metadata: expect.objectContaining({
          failureMessage: "Your card was declined.",
        }),
      })
    );
  });

  // ── charge.refunded (refund path) ─────────────────────────────────────────

  it("transitions gift to 'cancelled' on charge.refunded", async () => {
    mockUpdateGiftStatus.mockResolvedValue({ id: "gift-refund", status: "cancelled" });
    mockCreateAuditLog.mockResolvedValue("audit-id-3");

    mockConstructEvent.mockReturnValue({
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_test_refund",
          amount_refunded: 313,
          metadata: { giftId: "gift-refund" },
        },
      },
    });

    const res = await POST(makeRequest("{}", "t=1,v1=valid"));
    expect(res.status).toBe(200);

    expect(mockUpdateGiftStatus).toHaveBeenCalledWith("gift-refund", "cancelled");
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "gift_refunded",
        giftId: "gift-refund",
        metadata: expect.objectContaining({ provider: "stripe" }),
      })
    );
  });

  // ── Unhandled event types ──────────────────────────────────────────────────

  it("returns 200 without side effects for unhandled event types", async () => {
    mockConstructEvent.mockReturnValue({
      type: "customer.created",
      data: { object: {} },
    });

    const res = await POST(makeRequest("{}", "t=1,v1=valid"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(mockUpdateGiftStatus).not.toHaveBeenCalled();
  });
});

// ── Missing webhook secret ─────────────────────────────────────────────────
describe("POST /api/v1/payments/stripe/webhook — missing secret", () => {
  let POSTNoSecret: (req: NextRequest) => Promise<Response>;

  beforeAll(async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    await new Promise<void>((resolve) => {
      jest.isolateModules(async () => {
        const mod = await import("../route");
        POSTNoSecret = mod.POST;
        resolve();
      });
    });
  });

  afterAll(() => {
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";
  });

  it("returns 500 when STRIPE_WEBHOOK_SECRET is not configured", async () => {
    const res = await POSTNoSecret(makeRequest("{}", "t=1,v1=valid"));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/webhook secret not configured/i);
  });
});

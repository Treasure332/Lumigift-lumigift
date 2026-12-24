/**
 * @jest-environment node
 *
 * Integration tests for the Stripe webhook handler.
 * Mirrors the Paystack integration test pattern using an in-process handler
 * backed by a real PostgreSQL test database.
 *
 * Covers: payment success, payment failure, refund, duplicate-event idempotency.
 *
 * Closes #727
 */
import crypto from "crypto";
import { Pool } from "pg";

// ── Test DB setup ─────────────────────────────────────────────────────────────

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://lumigift:lumigift@localhost:5432/lumigift_test";

let pool: Pool;

beforeAll(async () => {
  pool = new Pool({ connectionString: TEST_DB_URL });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS gifts (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL,
      recipient_phone_hash TEXT NOT NULL,
      recipient_name TEXT NOT NULL,
      amount_ngn NUMERIC NOT NULL,
      amount_usdc TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_payment',
      unlock_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS stripe_processed_events (
      event_id TEXT PRIMARY KEY,
      processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
});

afterAll(async () => {
  await pool.query("DROP TABLE IF EXISTS stripe_processed_events");
  await pool.query("DROP TABLE IF EXISTS gifts");
  await pool.end();
});

beforeEach(async () => {
  await pool.query("TRUNCATE gifts, stripe_processed_events");
  await pool.query(`
    INSERT INTO gifts (id, sender_id, recipient_phone_hash, recipient_name, amount_ngn, amount_usdc, status, unlock_at)
    VALUES ('gift-stripe-1', 'user-1', 'hash123', 'Test Recipient', 5000, '3.1250000', 'pending_payment', NOW() + INTERVAL '7 days')
  `);
});

// ── Helpers ───────────────────────────────────────────────────────────────────

const WEBHOOK_SECRET = "whsec_integ_test_secret";

/**
 * Builds a Stripe-style webhook signature.
 * Format: `t=<timestamp>,v1=<hmac-sha256>`
 */
function signStripePayload(
  payload: string,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000)
): string {
  const signed = `${timestamp}.${payload}`;
  const sig = crypto.createHmac("sha256", secret).update(signed).digest("hex");
  return `t=${timestamp},v1=${sig}`;
}

type StripeEvent =
  | { type: "payment_intent.succeeded"; giftId: string; paymentIntentId: string }
  | { type: "payment_intent.payment_failed"; giftId: string; paymentIntentId: string }
  | { type: "charge.refunded"; giftId: string; chargeId: string };

/**
 * Minimal in-process handler that mirrors the production Stripe webhook logic
 * but uses the test DB pool instead of the in-memory gift store.
 */
async function handleStripeWebhook(
  rawBody: string,
  signature: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  // 1. Verify signature (Stripe format: t=<ts>,v1=<hmac>)
  const parts = Object.fromEntries(
    signature.split(",").map((p) => p.split("=") as [string, string])
  );
  const timestamp = parts["t"];
  const v1 = parts["v1"];
  if (!timestamp || !v1) {
    return { status: 400, body: { error: "Invalid Stripe-Signature format" } };
  }

  const signed = `${timestamp}.${rawBody}`;
  const expected = crypto.createHmac("sha256", WEBHOOK_SECRET).update(signed).digest("hex");

  if (
    !crypto.timingSafeEqual(
      Buffer.from(expected),
      Buffer.from(v1.padEnd(expected.length, "\0").slice(0, expected.length))
    )
  ) {
    return { status: 400, body: { error: "Invalid signature" } };
  }

  let event: { type: string; id: string; data: { object: Record<string, unknown> } };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { error: "Invalid JSON" } };
  }

  // 2. Idempotency check
  const dup = await pool.query("SELECT 1 FROM stripe_processed_events WHERE event_id = $1", [
    event.id,
  ]);
  if (dup.rowCount && dup.rowCount > 0) {
    return { status: 200, body: { received: true } };
  }

  const obj = event.data.object as Record<string, unknown>;
  const metadata = (obj.metadata ?? {}) as Record<string, string>;
  const giftId = metadata.giftId ?? null;

  // 3. Process event
  switch (event.type) {
    case "payment_intent.succeeded":
      if (giftId) {
        await pool.query("UPDATE gifts SET status = 'locked', updated_at = NOW() WHERE id = $1", [
          giftId,
        ]);
      }
      break;

    case "payment_intent.payment_failed":
      if (giftId) {
        await pool.query(
          "UPDATE gifts SET status = 'cancelled', updated_at = NOW() WHERE id = $1",
          [giftId]
        );
      }
      break;

    case "charge.refunded":
      if (giftId) {
        await pool.query(
          "UPDATE gifts SET status = 'cancelled', updated_at = NOW() WHERE id = $1",
          [giftId]
        );
      }
      break;

    default:
      // Unknown events are safely ignored
      break;
  }

  // 4. Record processed event
  await pool.query(
    "INSERT INTO stripe_processed_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING",
    [event.id]
  );

  return { status: 200, body: { received: true } };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("Stripe webhook integration (test DB)", () => {
  it("payment_intent.succeeded transitions gift to 'locked'", async () => {
    const body = JSON.stringify({
      id: "evt_success_001",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_test_001",
          amount: 313,
          currency: "usd",
          metadata: {
            giftId: "gift-stripe-1",
            senderId: "user-1",
            amountNgn: "5000",
            amountUsdc: "3.1250000",
            provider: "stripe",
          },
        },
      },
    });

    const res = await handleStripeWebhook(body, signStripePayload(body, WEBHOOK_SECRET));

    expect(res.status).toBe(200);
    const { rows } = await pool.query("SELECT status FROM gifts WHERE id = 'gift-stripe-1'");
    expect(rows[0].status).toBe("locked");
  });

  it("payment_intent.payment_failed transitions gift to 'cancelled'", async () => {
    const body = JSON.stringify({
      id: "evt_failed_001",
      type: "payment_intent.payment_failed",
      data: {
        object: {
          id: "pi_test_002",
          metadata: { giftId: "gift-stripe-1", senderId: "user-1" },
          last_payment_error: { message: "Your card was declined." },
        },
      },
    });

    const res = await handleStripeWebhook(body, signStripePayload(body, WEBHOOK_SECRET));

    expect(res.status).toBe(200);
    const { rows } = await pool.query("SELECT status FROM gifts WHERE id = 'gift-stripe-1'");
    expect(rows[0].status).toBe("cancelled");
  });

  it("charge.refunded transitions gift to 'cancelled'", async () => {
    // First fund the gift so it can be cancelled
    await pool.query("UPDATE gifts SET status = 'locked' WHERE id = 'gift-stripe-1'");

    const body = JSON.stringify({
      id: "evt_refund_001",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_test_refund",
          amount_refunded: 313,
          metadata: { giftId: "gift-stripe-1" },
        },
      },
    });

    const res = await handleStripeWebhook(body, signStripePayload(body, WEBHOOK_SECRET));

    expect(res.status).toBe(200);
    const { rows } = await pool.query("SELECT status FROM gifts WHERE id = 'gift-stripe-1'");
    expect(rows[0].status).toBe("cancelled");
  });

  it("duplicate webhook event is idempotently ignored", async () => {
    const body = JSON.stringify({
      id: "evt_dup_001",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_dup_001",
          metadata: { giftId: "gift-stripe-1" },
        },
      },
    });

    // First delivery
    await handleStripeWebhook(body, signStripePayload(body, WEBHOOK_SECRET));

    // Reset gift status to simulate re-delivery
    await pool.query("UPDATE gifts SET status = 'pending_payment' WHERE id = 'gift-stripe-1'");

    // Second delivery — must be ignored
    const res = await handleStripeWebhook(body, signStripePayload(body, WEBHOOK_SECRET));
    expect(res.status).toBe(200);

    const { rows } = await pool.query("SELECT status FROM gifts WHERE id = 'gift-stripe-1'");
    // Status unchanged because event was already processed
    expect(rows[0].status).toBe("pending_payment");
  });

  it("invalid signature returns 400 and leaves gift untouched", async () => {
    const body = JSON.stringify({
      id: "evt_badsig_001",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_badsig", metadata: { giftId: "gift-stripe-1" } } },
    });

    const res = await handleStripeWebhook(body, "t=1,v1=invalidsignature");
    expect(res.status).toBe(400);

    const { rows } = await pool.query("SELECT status FROM gifts WHERE id = 'gift-stripe-1'");
    expect(rows[0].status).toBe("pending_payment");
  });

  it("unknown event type is safely ignored", async () => {
    const body = JSON.stringify({
      id: "evt_unknown_001",
      type: "customer.created",
      data: { object: { id: "cus_001" } },
    });

    const res = await handleStripeWebhook(body, signStripePayload(body, WEBHOOK_SECRET));
    expect(res.status).toBe(200);

    // Gift must be unmodified
    const { rows } = await pool.query("SELECT status FROM gifts WHERE id = 'gift-stripe-1'");
    expect(rows[0].status).toBe("pending_payment");
  });
});

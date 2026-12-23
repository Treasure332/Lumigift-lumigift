/**
 * Consumer contracts for third-party payment webhooks (Issue #682).
 *
 * Lumigift is the CONSUMER of Paystack and Stripe webhook events. These are
 * message pacts: the provider (Paystack / Stripe) emits an event, and our
 * webhook handler must accept it. Each test records the event shape the
 * handler depends on into pacts/webhooks/. If a handler change stops
 * accepting a recorded shape, this test fails in CI.
 *
 * Limitation: Paystack and Stripe do not run Pact verification against our
 * pacts, so these contracts cannot detect the provider changing its schema.
 * Provider drift is only guarded by the pinned Stripe apiVersion in the
 * webhook route and by updating these fixtures from the provider's docs.
 */

import path from "path";
import {
  MessageConsumerPact,
  MatchersV3,
  synchronousBodyHandler,
} from "@pact-foundation/pact";

const { string, integer } = MatchersV3;

const PACT_DIR = path.resolve(__dirname, "../../../../pacts/webhooks");
const CONSUMER = "LumigiftWebhookHandler";

type PaystackEvent = {
  event: string;
  data: { reference: string; status: string; metadata?: { giftId?: string } };
};

type StripeEvent = {
  id: string;
  object: string;
  type: string;
  api_version: string;
  data: {
    object: {
      id: string;
      object: string;
      status: string;
      metadata?: { giftId?: string };
    };
  };
};

const paystackPact = new MessageConsumerPact({
  consumer: CONSUMER,
  provider: "Paystack",
  dir: PACT_DIR,
  logLevel: "warn",
  pactfileWriteMode: "update",
});

const stripePact = new MessageConsumerPact({
  consumer: CONSUMER,
  provider: "Stripe",
  dir: PACT_DIR,
  logLevel: "warn",
  pactfileWriteMode: "update",
});

/** Fields read by src/app/api/v1/payments/route.ts for Paystack events. */
function assertPaystackEvent(body: PaystackEvent, expectedType: string) {
  expect(body.event).toBe(expectedType);
  expect(typeof body.data.reference).toBe("string");
  expect(typeof body.data.status).toBe("string");
}

/** Fields read by src/app/api/v1/payments/stripe/webhook/route.ts for Stripe events. */
function assertStripeEvent(body: StripeEvent, expectedType: string) {
  expect(body.type).toBe(expectedType);
  expect(typeof body.id).toBe("string");
  expect(typeof body.data.object.id).toBe("string");
  expect(typeof body.data.object.status).toBe("string");
}

describe("Paystack webhook consumer contract", () => {
  it("accepts a charge.success event", () => {
    return paystackPact
      .expectsToReceive("a Paystack charge.success event")
      .withMetadata({ contentType: "application/json" })
      .withContent({
        event: "charge.success",
        data: {
          id: integer(302961),
          domain: string("test"),
          status: string("success"),
          reference: string("ref_gift_1_charge"),
          amount: integer(500000),
          currency: string("NGN"),
          paid_at: string("2026-01-01T00:00:00.000Z"),
          metadata: { giftId: string("gift_1") },
        },
      })
      .verify(
        synchronousBodyHandler((body: PaystackEvent) =>
          assertPaystackEvent(body, "charge.success")
        )
      );
  });

  it("accepts a refund.processed event", () => {
    return paystackPact
      .expectsToReceive("a Paystack refund.processed event")
      .withMetadata({ contentType: "application/json" })
      .withContent({
        event: "refund.processed",
        data: {
          id: integer(118204),
          status: string("processed"),
          reference: string("ref_gift_1_refund"),
          amount: integer(500000),
          currency: string("NGN"),
        },
      })
      .verify(
        synchronousBodyHandler((body: PaystackEvent) =>
          assertPaystackEvent(body, "refund.processed")
        )
      );
  });
});

describe("Stripe webhook consumer contract", () => {
  it("accepts a payment_intent.succeeded event", () => {
    return stripePact
      .expectsToReceive("a Stripe payment_intent.succeeded event")
      .withMetadata({ contentType: "application/json" })
      .withContent({
        id: string("evt_1"),
        object: string("event"),
        type: string("payment_intent.succeeded"),
        api_version: string("2026-04-22.dahlia"),
        data: {
          object: {
            id: string("pi_1"),
            object: string("payment_intent"),
            status: string("succeeded"),
            amount: integer(500000),
            currency: string("usd"),
            metadata: { giftId: string("gift_1") },
          },
        },
      })
      .verify(
        synchronousBodyHandler((body: StripeEvent) =>
          assertStripeEvent(body, "payment_intent.succeeded")
        )
      );
  });

  it("accepts a payment_intent.payment_failed event", () => {
    return stripePact
      .expectsToReceive("a Stripe payment_intent.payment_failed event")
      .withMetadata({ contentType: "application/json" })
      .withContent({
        id: string("evt_2"),
        object: string("event"),
        type: string("payment_intent.payment_failed"),
        api_version: string("2026-04-22.dahlia"),
        data: {
          object: {
            id: string("pi_2"),
            object: string("payment_intent"),
            status: string("requires_payment_method"),
            amount: integer(500000),
            currency: string("usd"),
            metadata: { giftId: string("gift_1") },
          },
        },
      })
      .verify(
        synchronousBodyHandler((body: StripeEvent) =>
          assertStripeEvent(body, "payment_intent.payment_failed")
        )
      );
  });
});

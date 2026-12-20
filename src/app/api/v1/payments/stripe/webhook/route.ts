/**
 * POST /api/v1/payments/stripe/webhook
 *
 * Handles Stripe webhook events for international card payments.
 *
 * ## Security — H-8 gate
 * STRIPE_WEBHOOK_SECRET **must** be set in production. The handler returns
 * HTTP 500 (not 200) when the secret is missing so Stripe retries the event
 * and the ops team is alerted via error monitoring.  Signature verification
 * uses `stripe.webhooks.constructEvent` which performs a timing-safe HMAC
 * comparison internally.
 *
 * ## Idempotency
 * Stripe may deliver the same event more than once. The handler is idempotent:
 * `updateGiftStatus` calls `assertValidTransition` which is a no-op when the
 * gift is already in the target state.
 *
 * ## Supported events
 * | Event                       | Action                                      |
 * |-----------------------------|---------------------------------------------|
 * | payment_intent.succeeded    | Transitions gift to "locked" (funded state) |
 * | payment_intent.payment_failed | Transitions gift to "cancelled"            |
 * | charge.refunded             | Transitions gift to "cancelled"             |
 *
 * All other event types return 200 without side effects.
 */
import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { updateGiftStatus } from "@/server/services/gift.service";
import { createAuditLog } from "@/server/services/audit.service";
import { getStripeClient } from "@/lib/stripe";
import type { ApiResponse } from "@/types";

// Next.js App Router does not pre-parse the body, so Stripe can read raw bytes.

export async function POST(req: NextRequest) {
  // ── H-8 gate: STRIPE_WEBHOOK_SECRET must be set in production ─────────────
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error("[stripe-webhook] STRIPE_WEBHOOK_SECRET is not configured");
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Stripe webhook secret not configured" },
      { status: 500 }
    );
  }

  const sig = req.headers.get("stripe-signature");
  if (!sig) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Missing Stripe-Signature header" },
      { status: 400 }
    );
  }

  let event: Stripe.Event;
  try {
    const rawBody = await req.text();
    event = getStripeClient().webhooks.constructEvent(rawBody, sig, webhookSecret);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid signature";
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: `Webhook signature verification failed: ${message}` },
      { status: 400 }
    );
  }

  // ── Route event to handler ─────────────────────────────────────────────────
  switch (event.type) {
    case "payment_intent.succeeded": {
      const intent = event.data.object as Stripe.PaymentIntent;
      const giftId = intent.metadata?.giftId;
      if (giftId) {
        await updateGiftStatus(giftId, "locked");
        await createAuditLog({
          eventType: "payment_received",
          giftId,
          userId: intent.metadata?.senderId,
          amountNgn: intent.metadata?.amountNgn ? Number(intent.metadata.amountNgn) : undefined,
          amountUsdc: intent.metadata?.amountUsdc,
          metadata: {
            provider: "stripe",
            paymentIntentId: intent.id,
            amountCents: intent.amount,
            currency: intent.currency,
          },
        });
      }
      break;
    }

    case "payment_intent.payment_failed": {
      const intent = event.data.object as Stripe.PaymentIntent;
      const giftId = intent.metadata?.giftId;
      if (giftId) {
        await updateGiftStatus(giftId, "cancelled");
        await createAuditLog({
          eventType: "payment_failed",
          giftId,
          userId: intent.metadata?.senderId,
          metadata: {
            provider: "stripe",
            paymentIntentId: intent.id,
            failureMessage: intent.last_payment_error?.message ?? "unknown",
          },
        });
      }
      break;
    }

    case "charge.refunded": {
      const charge = event.data.object as Stripe.Charge;
      // paymentIntentId stored in charge.payment_intent; metadata on the
      // linked PaymentIntent holds giftId. We use charge.metadata as a
      // fallback if Stripe copies it.
      const giftId = (charge.metadata as Record<string, string> | undefined)?.giftId ?? null;
      if (giftId) {
        await updateGiftStatus(giftId, "cancelled");
        await createAuditLog({
          eventType: "gift_refunded",
          giftId,
          metadata: {
            provider: "stripe",
            chargeId: charge.id,
            amountRefundedCents: charge.amount_refunded,
          },
        });
      }
      break;
    }

    default:
      // All unhandled event types are safely ignored.
      break;
  }

  return NextResponse.json<ApiResponse<{ received: boolean }>>({
    success: true,
    data: { received: true },
  });
}

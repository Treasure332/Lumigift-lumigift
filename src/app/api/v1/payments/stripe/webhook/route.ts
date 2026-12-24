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
import { createNotification } from "@/server/services/notification.service";
import { createAuditLog } from "@/server/services/audit.service";
import { getStripeClient } from "@/lib/stripe";
import { serverConfig } from "@/server/config";
import {
  startTimer,
  recordWebhookSuccess,
  recordWebhookFailure,
  recordStatusTransition,
} from "@/lib/metrics";
import type { ApiResponse } from "@/types";

// Next.js App Router does not pre-parse the body, so Stripe can read raw bytes.

const IDEMPOTENCY_TTL_SECONDS = 86_400; // 24 hours

export async function POST(req: NextRequest) {
  const elapsed = startTimer();

  // ── H-8 gate: STRIPE_WEBHOOK_SECRET must be set in production ─────────────
  // Guard is inside the handler so a missing env var is a 500 at request time,
  // not a module-level crash that breaks the build. Loaded from serverConfig
  // (validated/zod-parsed) rather than process.env directly (issue #512).
  const webhookSecret = serverConfig.stripe.webhookSecret;
  if (!webhookSecret) {
    recordWebhookFailure("stripe", "unknown", elapsed(), "missing_webhook_secret");
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Stripe webhook secret not configured" },
      { status: 500 }
    );
  }

  const sig = req.headers.get("stripe-signature");
  if (!sig) {
    recordWebhookFailure("stripe", "unknown", elapsed(), "missing_signature_header");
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
    recordWebhookFailure("stripe", "unknown", elapsed(), "signature_verification_failed", err);
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: `Webhook signature verification failed: ${message}` },
      { status: 400 }
    );
  }

  const eventType = event.type;

  try {
    // ── Route event to handler ───────────────────────────────────────────────
    switch (eventType) {
      case "payment_intent.succeeded": {
        const intent = event.data.object as Stripe.PaymentIntent;
        const giftId = intent.metadata?.giftId;
        if (giftId) {
          await updateGiftStatus(giftId, "locked");
          recordStatusTransition(giftId, "pending_payment", "locked", "webhook:stripe");
          await createNotification({
            userId: intent.metadata?.userId ?? giftId,
            type: "payment_received",
            title: "Payment received",
            message: `Payment for gift ${giftId} was received successfully.`,
            metadata: { giftId, provider: "stripe", eventId: event.id },
          });
          await createAuditLog({
            eventType: "payment_received",
            giftId,
            userId: intent.metadata?.senderId ?? intent.metadata?.userId,
            amountNgn: intent.metadata?.amountNgn ? Number(intent.metadata.amountNgn) : undefined,
            amountUsdc: intent.metadata?.amountUsdc,
            metadata: {
              provider: "stripe",
              eventId: event.id,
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
          recordStatusTransition(giftId, "pending_payment", "cancelled", "webhook:stripe");
          await createNotification({
            userId: intent.metadata?.userId ?? giftId,
            type: "payment_failed",
            title: "Payment failed",
            message: `Payment for gift ${giftId} failed.`,
            metadata: { giftId, provider: "stripe", eventId: event.id },
          });
          await createAuditLog({
            eventType: "payment_failed",
            giftId,
            userId: intent.metadata?.senderId ?? intent.metadata?.userId,
            metadata: {
              provider: "stripe",
              eventId: event.id,
              paymentIntentId: intent.id,
              amountCents: intent.amount,
              currency: intent.currency,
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
          recordStatusTransition(giftId, "locked", "cancelled", "webhook:stripe");
          await createNotification({
            userId: charge.metadata?.userId ?? giftId,
            type: "gift_refunded",
            title: "Gift refunded",
            message: `Gift ${giftId} has been refunded.`,
            metadata: { giftId, provider: "stripe", eventId: event.id },
          });
          await createAuditLog({
            eventType: "gift_refunded",
            giftId,
            userId: charge.metadata?.userId,
            metadata: {
              provider: "stripe",
              eventId: event.id,
              chargeId: charge.id,
              amountRefundedCents: charge.amount_refunded,
              currency: charge.currency,
            },
          });
        }
        break;
      }

      default:
        // All unhandled event types are safely ignored.
        break;
    }

    if (eventType === "charge.refunded" || eventType === "refund.updated") {
      const refundObj =
        eventType === "charge.refunded"
          ? (event.data.object as Stripe.Charge)
          : (event.data.object as Stripe.Refund);
      const refund =
        eventType === "charge.refunded"
          ? (refundObj as Stripe.Charge).refunds?.data?.[0]
          : (refundObj as Stripe.Refund);
      const giftId = refund?.metadata?.giftId;
      const refundReference = refund?.id ?? (refundObj as Stripe.Charge).id;

      if (giftId) {
        const refundStatus = refund?.status === "succeeded" ? "confirmed" : "processing";
        await updateGiftRefund(giftId, {
          refundStatus,
          refundReference,
        });

        if (refundStatus === "confirmed") {
          await updateGiftStatus(giftId, "cancelled");
          recordStatusTransition(giftId, "locked", "cancelled", "webhook:stripe");
        }
      }
    }

    recordWebhookSuccess("stripe", eventType, elapsed(), "processed");
    return NextResponse.json<ApiResponse<{ received: boolean }>>({
      success: true,
      data: { received: true },
    });
  } catch (err) {
    recordWebhookFailure("stripe", eventType, elapsed(), "processing_error", err);
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Internal error processing webhook" },
      { status: 500 }
    );
  }
}

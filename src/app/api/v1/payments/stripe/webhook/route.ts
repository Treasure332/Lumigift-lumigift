import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { updateGiftStatus } from "@/server/services/gift.service";
import { createNotification } from "@/server/services/notification.service";
import { createAuditLog } from "@/server/services/audit.service";
import { serverConfig } from "@/server/config";
import {
  startTimer,
  recordWebhookSuccess,
  recordWebhookFailure,
  recordStatusTransition,
} from "@/lib/metrics";
import type { ApiResponse } from "@/types";

// Lazily initialised so module evaluation at build time never throws.
let _stripe: Stripe | null = null;
function getStripe(): Stripe {
  if (!_stripe) {
    _stripe = new Stripe(serverConfig.stripe.secretKey ?? "", {
      apiVersion: "2026-04-22.dahlia",
    });
  }
  return _stripe;
}

// Next.js must not parse the body — Stripe needs the raw bytes for signature verification.
// In App Router, request body is not pre-parsed, so no config needed.

const IDEMPOTENCY_TTL_SECONDS = 86_400; // 24 hours

export async function POST(req: NextRequest) {
  const elapsed = startTimer();

  // Guard moved inside handler so missing env var is a 500 at request time,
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
    event = getStripe().webhooks.constructEvent(rawBody, sig, webhookSecret);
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
    if (eventType === "payment_intent.succeeded") {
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
          action: "payment_received",
          entityType: "gift",
          entityId: giftId,
          actorId: intent.metadata?.userId ?? null,
          metadata: {
            provider: "stripe",
            eventId: event.id,
            amount: intent.amount,
            currency: intent.currency,
          },
        });
      }
    } else if (eventType === "payment_intent.payment_failed") {
      const intent = event.data.object as Stripe.PaymentIntent;
      const giftId = intent.metadata?.giftId;
      if (giftId) {
        await updateGiftStatus(giftId, "payment_failed");
        recordStatusTransition(giftId, "pending_payment", "payment_failed", "webhook:stripe");
        await createNotification({
          userId: intent.metadata?.userId ?? giftId,
          type: "payment_failed",
          title: "Payment failed",
          message: `Payment for gift ${giftId} failed.`,
          metadata: { giftId, provider: "stripe", eventId: event.id },
        });
        await createAuditLog({
          action: "payment_failed",
          entityType: "gift",
          entityId: giftId,
          actorId: intent.metadata?.userId ?? null,
          metadata: {
            provider: "stripe",
            eventId: event.id,
            amount: intent.amount,
            currency: intent.currency,
            failureMessage: intent.last_payment_error?.message ?? null,
          },
        });
      }
    } else if (eventType === "charge.refunded") {
      const charge = event.data.object as Stripe.Charge;
      const giftId = charge.metadata?.giftId;
      if (giftId) {
        await updateGiftStatus(giftId, "refunded");
        recordStatusTransition(giftId, "locked", "refunded", "webhook:stripe");
        await createNotification({
          userId: charge.metadata?.userId ?? giftId,
          type: "gift_refunded",
          title: "Gift refunded",
          message: `Gift ${giftId} has been refunded.`,
          metadata: { giftId, provider: "stripe", eventId: event.id },
        });
        await createAuditLog({
          action: "gift_refunded",
          entityType: "gift",
          entityId: giftId,
          actorId: charge.metadata?.userId ?? null,
          metadata: {
            provider: "stripe",
            eventId: event.id,
            amount: charge.amount_refunded,
            currency: charge.currency,
          },
        });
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

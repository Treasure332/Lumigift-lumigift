/**
 * POST /api/v1/payments/stripe
 *
 * Creates a Stripe PaymentIntent for an international card payment.
 *
 * ## Request body
 * ```json
 * { "giftId": "uuid", "amountNgn": 5000 }
 * ```
 *
 * ## Response
 * ```json
 * { "success": true, "data": { "clientSecret": "pi_…_secret_…", "paymentIntentId": "pi_…", "amountUsd": 3.13 } }
 * ```
 *
 * The frontend must call `stripe.confirmCardPayment(clientSecret)` to complete
 * the payment. On success Stripe fires `payment_intent.succeeded` to the
 * webhook endpoint which transitions the gift to `"locked"`.
 *
 * ## Currency conversion
 * NGN → USDC via live exchange rate → USD (1 USDC ≈ 1 USD) → Stripe cents.
 * See `src/lib/stripe.ts` for the arithmetic.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { createPaymentIntent, ngnToUsd } from "@/lib/stripe";
import { getExchangeRate } from "@/server/services/exchange-rate.service";
import { getGiftById } from "@/server/services/gift.service";
import { withErrorHandler, withCsrf } from "@/server/middleware";
import type { ApiResponse } from "@/types";

export const POST = withErrorHandler(
  withCsrf(async (req: NextRequest) => {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Unauthorised" },
        { status: 401 }
      );
    }

    const body = await req.json().catch(() => null);
    const giftId: string | undefined = body?.giftId;
    const amountNgnRaw: unknown = body?.amountNgn;

    if (!giftId || typeof giftId !== "string") {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "giftId is required" },
        { status: 400 }
      );
    }

    // Validate the gift exists and belongs to this sender.
    const gift = await getGiftById(giftId);
    if (!gift) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Gift not found" },
        { status: 404 }
      );
    }
    if (gift.senderId !== session.user.id) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Forbidden" },
        { status: 403 }
      );
    }
    if (gift.status !== "pending_payment") {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: `Gift is not in pending_payment state (current: ${gift.status})` },
        { status: 409 }
      );
    }

    // Use the gift's NGN amount; ignore any amount passed in the body to
    // prevent manipulation.
    const amountNgn = gift.amountNgn;
    void amountNgnRaw; // unused — amount comes from the gift record

    // Fetch live exchange rate.
    const { ngnPerUsdc } = await getExchangeRate();
    const amountUsd = ngnToUsd(amountNgn, ngnPerUsdc);

    // Resolve sender email from session (may be undefined for phone-only users).
    const email = (session.user as { email?: string }).email ?? `${session.user.id}@lumigift.app`;

    const result = await createPaymentIntent({
      giftId,
      senderId: session.user.id,
      amountUsd,
      email,
      amountNgn,
      amountUsdc: gift.amountUsdc,
    });

    return NextResponse.json<ApiResponse<typeof result & { amountUsd: number }>>({
      success: true,
      data: { ...result, amountUsd },
    });
  })
);

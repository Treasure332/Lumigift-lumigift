/**
 * stripe.ts — Lumigift Stripe payment helpers
 *
 * Handles creation of Stripe Payment Intents for international card payments.
 *
 * ## Currency flow
 * - Sender is charged in **USD** via Stripe (card-on-file, international).
 * - The USD amount is derived from the NGN gift amount at the current
 *   NGN/USDC exchange rate: USD ≈ USDC because USDC is 1:1 with USD.
 * - On webhook confirmation the gift transitions to `"locked"` and the
 *   equivalent USDC is locked in the Soroban escrow contract.
 *
 * ## Amount arithmetic
 * Stripe accepts amounts in the **smallest currency unit** (cents for USD).
 * We convert: cents = floor(usdc_amount * 100)
 * This is floor-rounded so we never charge more than the USDC value rounded up.
 */

import Stripe from "stripe";
import { serverConfig } from "@/server/config";

// ── Lazy singleton ────────────────────────────────────────────────────────────

let _stripe: Stripe | null = null;

/** Returns the shared Stripe client, initialised lazily on first call. */
export function getStripeClient(): Stripe {
  if (!_stripe) {
    _stripe = new Stripe(serverConfig.stripe.secretKey, {
      apiVersion: "2026-04-22.dahlia",
    });
  }
  return _stripe;
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface CreatePaymentIntentParams {
  /** Gift UUID — stored in PaymentIntent metadata for webhook correlation. */
  giftId: string;
  /** Sender user ID — stored in metadata for audit. */
  senderId: string;
  /** USD amount as a decimal (e.g. 3.25 for $3.25). Derived from NGN ÷ rate. */
  amountUsd: number;
  /** Sender email for Stripe receipt. */
  email: string;
  /** NGN amount — stored in metadata for audit/display. */
  amountNgn: number;
  /** USDC equivalent string (7 d.p.) — stored in metadata. */
  amountUsdc: string;
}

export interface CreatePaymentIntentResult {
  /** Client secret returned to the frontend to complete the payment. */
  clientSecret: string;
  /** PaymentIntent ID (`pi_…`). */
  paymentIntentId: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Converts a USD decimal amount to Stripe cents (smallest unit).
 * Uses floor to avoid over-charging by a rounding artifact.
 *
 * @param usdFloat - Dollar amount as a float (e.g. 3.5 → 350 cents).
 * @returns Integer cent amount.
 */
export function usdToCents(usdFloat: number): number {
  if (!Number.isFinite(usdFloat) || usdFloat < 0) {
    throw new TypeError(`usdToCents: expected a non-negative finite number, got ${usdFloat}`);
  }
  return Math.floor(usdFloat * 100);
}

/**
 * Derives the USD charge amount from an NGN amount using the live NGN/USDC rate.
 * Since 1 USDC ≈ 1 USD, this is equivalent to converting NGN → USDC.
 *
 * @param amountNgn   - Gift amount in NGN.
 * @param ngnPerUsdc  - Live exchange rate (NGN per USDC).
 * @returns USD amount as a float rounded to 2 decimal places.
 */
export function ngnToUsd(amountNgn: number, ngnPerUsdc: number): number {
  if (!Number.isFinite(amountNgn) || amountNgn <= 0) {
    throw new TypeError(`ngnToUsd: amountNgn must be a positive finite number, got ${amountNgn}`);
  }
  if (!Number.isFinite(ngnPerUsdc) || ngnPerUsdc <= 0) {
    throw new TypeError(`ngnToUsd: ngnPerUsdc must be a positive finite number, got ${ngnPerUsdc}`);
  }
  // 1 USDC ≈ 1 USD
  const usd = amountNgn / ngnPerUsdc;
  // Round to 2 d.p. — Stripe requires whole cents but we return the float here
  return Math.round(usd * 100) / 100;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Creates a Stripe PaymentIntent for an international card payment.
 *
 * The PaymentIntent is created with `confirm: false` so the frontend can
 * complete the payment using `stripe.confirmCardPayment(clientSecret)`.
 *
 * Metadata stored on the PaymentIntent (available in webhook events):
 * - `giftId`      — correlates the webhook to the Lumigift gift record
 * - `senderId`    — sender user ID for audit
 * - `amountNgn`   — original NGN amount for display/audit
 * - `amountUsdc`  — USDC equivalent for escrow locking
 * - `provider`    — `"stripe"` sentinel
 *
 * @returns `{ clientSecret, paymentIntentId }` to send to the frontend.
 * @throws If the Stripe API returns an error.
 */
export async function createPaymentIntent(
  params: CreatePaymentIntentParams
): Promise<CreatePaymentIntentResult> {
  const { giftId, senderId, amountUsd, email, amountNgn, amountUsdc } = params;

  const amountCents = usdToCents(amountUsd);

  // Stripe requires amount > 0.50 USD (50 cents). Guard here to surface a
  // clear error rather than a cryptic Stripe API error.
  if (amountCents < 50) {
    throw new Error(
      `Stripe minimum charge is $0.50 (50 cents). Calculated amount: ${amountCents} cents ` +
        `(₦${amountNgn} at current rate).`
    );
  }

  const stripe = getStripeClient();

  const intent = await stripe.paymentIntents.create({
    amount: amountCents,
    currency: "usd",
    receipt_email: email,
    metadata: {
      giftId,
      senderId,
      amountNgn: String(amountNgn),
      amountUsdc,
      provider: "stripe",
    },
    // automatic_payment_methods enables card, Link, etc. without hardcoding
    // payment method types.
    automatic_payment_methods: { enabled: true },
    description: `Lumigift — gift ${giftId}`,
  });

  if (!intent.client_secret) {
    throw new Error("Stripe did not return a client_secret for the PaymentIntent.");
  }

  return {
    clientSecret: intent.client_secret,
    paymentIntentId: intent.id,
  };
}

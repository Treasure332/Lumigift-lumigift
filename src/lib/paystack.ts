import axios from "axios";
import Stripe from "stripe";
import { serverConfig } from "@/server/config";

const paystackClient = axios.create({
  baseURL: "https://api.paystack.co",
  headers: {
    Authorization: `Bearer ${serverConfig.paystack.secretKey}`,
    "Content-Type": "application/json",
  },
});

export interface InitializePaymentParams {
  email: string;
  amountKobo: number; // Paystack uses kobo (1 NGN = 100 kobo)
  reference: string;
  callbackUrl: string;
  metadata?: Record<string, unknown>;
}

export interface InitializePaymentResult {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

/**
 * Initializes a Paystack payment session and returns the checkout URL.
 *
 * @param params - Payment parameters including email, amount in kobo, reference,
 *   callback URL, and optional metadata.
 * @returns An object containing the `authorizationUrl` to redirect the user to,
 *   the `accessCode`, and the `reference`.
 * @throws If the Paystack API returns a non-2xx response.
 */
export async function initializePayment(
  params: InitializePaymentParams
): Promise<InitializePaymentResult> {
  const { data } = await paystackClient.post("/transaction/initialize", {
    email: params.email,
    amount: params.amountKobo,
    reference: params.reference,
    callback_url: params.callbackUrl,
    metadata: params.metadata,
  });

  return {
    authorizationUrl: data.data.authorization_url,
    accessCode: data.data.access_code,
    reference: data.data.reference,
  };
}

/**
 * Verifies a Paystack transaction by its reference string.
 *
 * @param reference - The unique transaction reference (e.g. `lumigift_<uuid>`).
 * @returns An object with the transaction `status`, `amountKobo`, and `reference`.
 * @throws If the Paystack API returns a non-2xx response.
 */
export async function verifyPayment(reference: string): Promise<{
  status: "success" | "failed" | "pending";
  amountKobo: number;
  reference: string;
}> {
  const { data } = await paystackClient.get(`/transaction/verify/${reference}`);
  return {
    status: data.data.status,
    amountKobo: data.data.amount,
    reference: data.data.reference,
  };
}

/**
 * Converts a Nigerian Naira amount to kobo (Paystack's smallest currency unit).
 * 1 NGN = 100 kobo.
 *
 * Delegates to the canonical integer-arithmetic implementation in
 * `@/lib/currency` (floor rounding — never overstates the charge).
 * Re-exported here so existing call-sites that import from paystack don't need
 * to change their import path.
 */
export { ngnToKobo } from "@/lib/currency";

/**
 * Initiates a refund for a Paystack transaction.
 *
 * @param reference - The transaction reference to refund.
 * @returns An object containing the refund `status`.
 * @throws If the Paystack API returns a non-2xx response.
 */
export async function refundPayment(reference: string): Promise<{ status: string }> {
  const { data } = await paystackClient.post("/refund", { transaction: reference });
  return { status: data.data.status };
}

let stripeClient: Stripe | null = null;

function getStripeClient(): Stripe {
  if (!stripeClient) {
    stripeClient = new Stripe(serverConfig.stripe.secretKey, {
      apiVersion: "2024-06-20",
    });
  }
  return stripeClient;
}

export interface StripeRefundResult {
  refundId: string;
  status: string;
}

/**
 * Initiates a refund for a Stripe payment intent.
 *
 * @param paymentIntentId - The original Stripe PaymentIntent id to refund.
 * @param amount - Optional amount in the smallest currency unit (e.g. cents).
 *   When omitted, Stripe refunds the full remaining amount.
 * @returns An object containing the Stripe refund `refundId` and `status`.
 * @throws If the Stripe API returns an error.
 */
export async function refundStripePayment(
  paymentIntentId: string,
  amount?: number
): Promise<StripeRefundResult> {
  const stripe = getStripeClient();
  const refund = await stripe.refunds.create({
    payment_intent: paymentIntentId,
    ...(amount !== undefined ? { amount } : {}),
  });
  return { refundId: refund.id, status: refund.status ?? "pending" };
}

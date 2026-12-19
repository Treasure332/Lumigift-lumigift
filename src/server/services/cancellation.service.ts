import { refundPayment } from "@/lib/paystack";
import { refundStripePayment } from "@/lib/stripe";
import { cancelEscrow } from "@/lib/contracts/escrow-client";
import { AppError } from "@/server/errors";
import { cancelGift, updateGiftRefund } from "./gift.service";
import { notifySenderRefundProcessed } from "./notification.service";
import type { Gift, GiftStatus, RefundStatus } from "@/types";

/**
 * Gift cancellation policy (Issue #147).
 *
 * Eligibility mirrors the escrow contract's `cancel` entry point
 * (contracts/escrow/src/lib.rs): the sender may cancel at any time until the
 * escrow is claimed or already cancelled. There is no unlock-time restriction
 * on-chain, so there is none here either. Off-chain-only statuses are mapped
 * to the nearest on-chain equivalent:
 *
 * | Gift status       | Contract state       | Cancellable | Refund       |
 * | ----------------- | -------------------- | ----------- | ------------ |
 * | draft             | not initialised      | yes         | not_required |
 * | pending_payment   | not initialised      | yes         | not_required |
 * | funded            | Locked               | yes         | pending      |
 * | locked            | Locked               | yes         | pending      |
 * | unlocked          | Unlocked             | yes         | pending      |
 * | claimed           | Claimed (terminal)   | no          | —            |
 * | cancelled         | Cancelled (terminal) | no          | —            |
 * | expired           | refunded by cron     | no          | —            |
 *
 * See docs/product/gift-cancellation-policy.md for the user-facing copy.
 */

export const SUPPORT_URL = "/help#cancellation-policy";

/**
 * On-chain cancellation reason codes (Issue #543).
 *
 * These mirror the `reason: u32` argument of the escrow contract's `cancel`
 * entry point (contracts/escrow/src/lib.rs) and are stored on-chain and
 * emitted in the `GiftCancelled` event so analytics and dispute resolution do
 * not have to rely on the off-chain database.
 */
export const CancelReason = {
  /** The sender explicitly asked to cancel the gift. */
  SenderRequested: 1,
  /** The gift passed its expiry window and is being refunded. */
  Expired: 2,
  /** An administrator cancelled the gift. */
  Admin: 3,
} as const;

export type CancelReasonCode = (typeof CancelReason)[keyof typeof CancelReason];

/** Who initiated the cancellation — mapped to an on-chain {@link CancelReason}. */
export type CancelInitiator = "sender" | "expiry" | "admin";

/** Maps a cancellation initiator onto its on-chain reason code. */
export function toCancelReason(initiator: CancelInitiator): CancelReasonCode {
  switch (initiator) {
    case "expiry":
      return CancelReason.Expired;
    case "admin":
      return CancelReason.Admin;
    case "sender":
    default:
      return CancelReason.SenderRequested;
  }
}

/** Statuses from which the sender may cancel. */
export const CANCELLABLE_STATUSES: ReadonlySet<GiftStatus> = new Set<GiftStatus>([
  "draft",
  "pending_payment",
  "funded",
  "locked",
  "unlocked",
]);

/** Statuses where the sender's payment has been captured and must be refunded. */
const PAID_STATUSES: ReadonlySet<GiftStatus> = new Set<GiftStatus>([
  "funded",
  "locked",
  "unlocked",
]);

/**
 * Statuses eligible for automatic refunds on cancellation (Issue #717).
 * Gifts in `draft` or `unlocked` are not auto-refunded through this path.
 */
export const REFUNDABLE_STATUSES: ReadonlySet<GiftStatus> = new Set<GiftStatus>([
  "pending_payment",
  "funded",
  "locked",
]);

/** Statuses where USDC is already locked in the escrow contract. */
const ESCROW_LOCKED_STATUSES: ReadonlySet<GiftStatus> = new Set<GiftStatus>([
  "funded",
  "locked",
]);

const INELIGIBLE_REASONS: Partial<Record<GiftStatus, string>> = {
  claimed: "This gift has already been claimed by the recipient.",
  cancelled: "This gift has already been cancelled.",
  expired: "This gift has expired and is refunded automatically.",
};

export interface CancellationEligibility {
  eligible: boolean;
  /** Why the gift cannot be cancelled — present only when `eligible` is false. */
  reason?: string;
  /** Whether a refund will be issued if the sender cancels. */
  refundRequired: boolean;
  /** Plain-language consequences shown in the confirmation dialog. */
  consequences: string[];
  supportUrl: string;
}

/**
 * Describes whether a gift may be cancelled and what will happen if it is.
 * Pure — performs no I/O, so the UI and API share the same rules.
 */
export function getCancellationEligibility(gift: Gift): CancellationEligibility {
  if (!CANCELLABLE_STATUSES.has(gift.status)) {
    return {
      eligible: false,
      reason: INELIGIBLE_REASONS[gift.status] ?? "This gift cannot be cancelled.",
      refundRequired: false,
      consequences: [],
      supportUrl: SUPPORT_URL,
    };
  }

  const refundRequired = PAID_STATUSES.has(gift.status);
  const consequences = [
    `${gift.recipientName} will no longer be able to claim this gift.`,
    "Cancellation is permanent and cannot be undone.",
  ];
  if (refundRequired) {
    consequences.push(
      "Your payment will be refunded to the original payment method. Refunds usually settle within 3–5 business days.",
      "Payment processing fees may not be refundable."
    );
  } else {
    consequences.push("No payment was taken, so there is nothing to refund.");
  }
  if (gift.status === "unlocked") {
    consequences.push("This gift is already unlocked — the recipient may be about to claim it.");
  }

  return { eligible: true, refundRequired, consequences, supportUrl: SUPPORT_URL };
}

/** Maps a Paystack refund status onto our {@link RefundStatus}. */
export function mapProviderRefundStatus(status: string): RefundStatus {
  switch (status) {
    case "processed":
      return "processed";
    case "failed":
    case "needs-attention":
      return "failed";
    default:
      return "pending";
  }
}

/** Maps a Stripe refund status onto our {@link RefundStatus}. */
export function mapStripeRefundStatus(status: string): RefundStatus {
  switch (status) {
    case "succeeded":
      return "processed";
    case "failed":
    case "canceled":
      return "failed";
    default:
      return "pending";
  }
}

interface ProviderRefundResult {
  status: RefundStatus;
  reference: string;
}

/**
 * Requests a refund from the original payment provider (Paystack or Stripe)
 * based on the payment method used to fund the gift.
 */
async function requestProviderRefund(gift: Gift): Promise<ProviderRefundResult> {
  const method = (gift.paymentMethod ?? "paystack").toLowerCase();

  if (method === "stripe") {
    const reference = gift.paymentReference ?? `lumigift_${gift.id}`;
    const { status, id } = await refundStripePayment(reference);
    return { status: mapStripeRefundStatus(status), reference: id ?? reference };
  }

  // Default: Paystack. Reference convention matches gift creation.
  const reference = gift.paymentReference ?? `lumigift_${gift.id}`;
  const { status, reference: providerRef } = await refundPayment(reference);
  return { status: mapProviderRefundStatus(status), reference: providerRef ?? reference };
}

/**
 * Cancels a gift on behalf of its sender, refunding the payment if one was
 * captured. Ownership must already have been checked by the caller.
 *
 * The refund is requested *before* the status change: if the provider call
 * throws, the gift stays active so the sender can retry or contact support
 * instead of ending up cancelled with no refund in flight.
 *
 * @param initiator Who is cancelling — defaults to the sender. Determines the
 *   on-chain reason code passed to the escrow contract's `cancel(reason)`.
 * @throws {@link AppError} `GIFT_NOT_CANCELLABLE` (409) when ineligible.
 * @throws {@link AppError} `REFUND_FAILED` (502) when the provider rejects the refund request.
 */
export async function cancelGiftForSender(
  gift: Gift,
  initiator: CancelInitiator = "sender"
): Promise<Gift> {
  const eligibility = getCancellationEligibility(gift);
  if (!eligibility.eligible) {
    throw new AppError("GIFT_NOT_CANCELLABLE", eligibility.reason!, 409);
  }

  // Issue #717: automatic refunds only apply to pending_payment, funded, locked.
  const refundEligible = REFUNDABLE_STATUSES.has(gift.status);

  let refundStatus: RefundStatus = "not_required";
  let refundReference: string | undefined;

  if (refundEligible) {
    // If USDC is already locked in escrow, cancel on-chain before any fiat refund.
    if (ESCROW_LOCKED_STATUSES.has(gift.status)) {
      try {
        await cancelEscrow(gift.id, toCancelReason(initiator));
      } catch (err) {
        throw new AppError(
          "ESCROW_CANCEL_FAILED",
          "We couldn't release the funds from escrow, so the gift has not been cancelled. Please try again or contact support.",
          502,
          err
        );
      }
    }

    if (eligibility.refundRequired) {
      try {
        const result = await requestProviderRefund(gift);
        refundStatus = result.status;
        refundReference = result.reference;
      } catch (err) {
        throw new AppError(
          "REFUND_FAILED",
          "We couldn't start your refund, so the gift has not been cancelled. Please try again or contact support.",
          502,
          err
        );
      }
    }
  }

  // Persist refund_status and refund_reference on the gift record.
  if (refundReference !== undefined || refundStatus !== "not_required") {
    await updateGiftRefund(gift.id, refundStatus, refundReference);
  }

  const cancelled = await cancelGift(gift.id, refundStatus, toCancelReason(initiator));
  if (!cancelled) throw new AppError("GIFT_NOT_FOUND", "Gift not found", 404);

  // Notify the sender once the refund has been processed.
  if (refundStatus === "processed") {
    await notifySenderRefundProcessed(cancelled, refundReference);
  }

  return cancelled;
}

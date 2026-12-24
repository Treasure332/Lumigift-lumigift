import { randomUUID, createHash } from "crypto";
import pool from "@/lib/db";
import type { Gift, GiftStatus, RefundStatus } from "@/types";
import type { CreateGiftInput, GiftFilters } from "@/types/schemas";
import { initializePayment, ngnToKobo } from "@/lib/paystack";
import { formatNGN } from "@/lib/currency";
import { serverConfig } from "@/server/config";
import { assertValidTransition } from "./gift-state-machine";
import { createGiftInvitation } from "./invitation.service";
import { sendGiftInvitation } from "@/lib/sms";
import { issueClaimToken } from "./claim-token.service";
import { sendClaimDeepLinkSms } from "@/lib/sms";
import { stripHtmlTags } from "@/lib/sanitize";
import { createAuditLog } from "./audit.service";
import { sendGiftReceivedEmail } from "@/lib/email";
import type { GiftCursorPosition } from "./gift-cursor";
import { incrementFunnelCounter, recordFunnelTransition } from "@/lib/metrics";
import { creditReferralOnFirstPayment } from "./referral.service";
import { recordInAppNotification } from "./in-app-notification.service";
import {
  findGiftById,
  findGiftsBySender,
  findGiftsByRecipientHash,
  transitionGiftStatus,
} from "./gift.db";

// NOTE (issue #707): the legacy in-memory `gifts` Map has been removed.
// All gift state is now read from and written to the database so that the
// scheduler and other services behave correctly across multiple serverless
// instances. Do not reintroduce an in-memory store for production paths.

let _stripe: Stripe | null = null;
function getStripe(): Stripe {
  if (!_stripe) {
    _stripe = new Stripe(serverConfig.stripe.secretKey ?? "", {
      apiVersion: "2026-04-22.dahlia",
    });
  }
  return _stripe;
}

// ─── Exchange rate helper ─────────────────────────────────────────────────────
import { getExchangeRate, lockExchangeRate } from "@/server/services/exchange-rate.service";
import { recordPaymentCurrency } from "./gift.db";

/**
 * Thrown when the exchange-rate feed is unavailable and no cached rate within
 * the acceptable staleness window can be served (issue #654). Callers should
 * map this to an HTTP `503 Service Unavailable` response.
 */
export class ExchangeRateUnavailableError extends Error {
  public readonly statusCode = 503;

  constructor(message = "Exchange rate is temporarily unavailable. Please try again shortly.") {
    super(message);
    this.name = "ExchangeRateUnavailableError";
  }
}

/**
 * Normalises any exchange-rate failure (circuit open, stale cache, missing
 * cache, network error) into an {@link ExchangeRateUnavailableError} so the
 * API layer can consistently return `503 Service Unavailable`.
 */
function toExchangeRateUnavailableError(err: unknown): ExchangeRateUnavailableError {
  if (err instanceof ExchangeRateUnavailableError) return err;
  const detail = err instanceof Error ? err.message : String(err);
  console.error("[gift] exchange rate unavailable:", detail);
  return new ExchangeRateUnavailableError();
}

/**
 * Approximate USD cross-rates used to convert the live NGN/USD rate into
 * GBP/EUR for Stripe. These are refreshed independently of the NGN/USDC feed
 * since Stripe settles in the destination currency, not USDC. Issue #527.
 */
const USD_CROSS_RATES: Record<"gbp" | "eur", number> = { gbp: 0.78, eur: 0.92 };

/**
 * Converts an NGN amount into Stripe's minor units for `currency`, locking
 * the rate at order creation time so later FX moves don't affect this charge.
 */
async function lockStripeAmount(
  amountNgn: number,
  currency: "usd" | "gbp" | "eur"
): Promise<number> {
  const { ngnPerUsdc } = await getExchangeRate(); // USDC ≈ USD peg
  const usd = amountNgn / ngnPerUsdc;
  const major = currency === "usd" ? usd : usd * USD_CROSS_RATES[currency];
  return Math.round(major * 100);
}

/**
 * Converts a Nigerian Naira amount to its USDC equivalent using the live
 * NGN/USDC exchange rate fetched from Stellar Horizon (Redis-cached for 60 s).
 *
 * @param ngn - Amount in Nigerian Naira.
 * @returns The USDC equivalent formatted to 7 decimal places (Stellar precision).
 */
export async function ngnToUsdc(ngn: number): Promise<string> {
  const { ngnPerUsdc } = await getExchangeRate();
  return (ngn / ngnPerUsdc).toFixed(7);
}

/**
 * Thrown when a gift with the same sender, recipient, and amount already
 * exists in a non-terminal state. Prevents accidental duplicate submissions
 * (e.g. double-clicking the "Send gift" button).
 */
export class DuplicateGiftError extends Error {
  constructor(public readonly existingGiftId: string) {
    super("A matching gift is already in progress");
    this.name = "DuplicateGiftError";
  }
}

/**
 * Returns an existing non-terminal gift matching the sender/recipient/amount
 * tuple, or `null` if none exists. Used for duplicate-gift prevention.
 *
 * Backed by the database (issue #707) so duplicate detection works across
 * multiple serverless instances.
 */
async function findDuplicateGift(
  senderId: string,
  recipientPhoneHash: string,
  amountNgn: number
): Promise<Gift | null> {
  const nonTerminal: GiftStatus[] = ["pending_payment", "funded", "locked", "unlocked"];
  const { rows } = await pool.query<Gift>(
    `SELECT * FROM gifts
      WHERE sender_id = $1
        AND recipient_phone_hash = $2
        AND amount_ngn = $3
        AND deleted_at IS NULL
        AND status = ANY($4::text[])
      LIMIT 1`,
    [senderId, recipientPhoneHash, amountNgn, nonTerminal]
  );
  return rows[0] ?? null;
}

/** Hash a phone number for storage. Plaintext is never persisted. */
export function hashPhone(phone: string): string {
  return createHash("sha256").update(phone).digest("hex");
}

/**
 * Creates a new gift record and initializes a Paystack payment session.
 *
 * The gift is stored with status `"pending_payment"` until the Paystack
 * callback confirms the NGN payment, at which point it transitions to
 * `"funded"` and the USDC is locked in the escrow contract.
 *
 * If the recipient is not registered, an invitation token is created and sent via SMS.
 *
 * @param senderId - The authenticated user's ID.
 * @param input - Validated gift creation input (recipient, amount, unlock date, etc.).
 * @param recipientIsRegistered - Whether the recipient is already registered on Lumigift.
 * @returns The created {@link Gift} and either the Paystack `paymentUrl` to redirect the user to
 *   or, for Stripe, the PaymentIntent `clientSecret` for the embedded Payment Element.
 * @throws If the exchange rate fetch or Paystack initialization fails.
 */
export async function createGift(
  senderId: string,
  input: CreateGiftInput,
  recipientIsRegistered: boolean = true
): Promise<{ gift: Gift; paymentUrl: string; clientSecret?: string }> {
  // ── Daily sending limit check ──────────────────────────────────────────────
  const { dailyLimitNgn } = serverConfig.giftLimits;
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const { rows: dailyRows } = await pool.query<{ total: string | null }>(
    `SELECT COALESCE(SUM(amount_ngn), 0)::text AS total
       FROM gifts
      WHERE sender_id = $1
        AND deleted_at IS NULL
        AND created_at >= $2`,
    [senderId, todayStart]
  );
  const todayTotal = Number(dailyRows[0]?.total ?? 0);
  if (todayTotal + input.amountNgn > dailyLimitNgn) {
    throw new Error(`Daily sending limit of ${formatNGN(dailyLimitNgn)} exceeded`);
  }

  const recipientPhoneHash = hashPhone(input.recipientPhone);

  // ── Duplicate gift prevention ──────────────────────────────────────────────
  const duplicate = await findDuplicateGift(senderId, recipientPhoneHash, input.amountNgn);
  if (duplicate) {
    throw new DuplicateGiftError(duplicate.id);
  }

  const id = randomUUID();
  let amountUsdc: string;
  try {
    amountUsdc = await ngnToUsdc(input.amountNgn);
  } catch (err: unknown) {
    throw toExchangeRateUnavailableError(err);
  }
  const paymentReference = `lumigift_${id}`;

  // Sanitize message content to prevent stored XSS
  const sanitizedMessage = input.message ? stripHtmlTags(input.message) : undefined;

  // ── Atomically persist gift + payment reference in one DB transaction ──────
  // This satisfies issue #55: gift row, payment reference, and initial status
  // are written atomically. If the Paystack call below fails after this point
  // the gift record exists as pending_payment and can be retried. If the DB
  // write itself fails, no partial state is left.
  const gift = await persistGiftWithPaymentRef({
    id,
    senderId,
    recipientPhoneHash,
    recipientName: input.recipientName,
    recipientEmail: input.recipientEmail || undefined,
    amountNgn: input.amountNgn,
    amountUsdc,
    message: sanitizedMessage,
    themeId: input.themeId,
    occasion: input.occasion,
    unlockAt: new Date(input.unlockAt),
    provider: "paystack",
    paymentReference,
  });

  incrementFunnelCounter("gifts_created");

  // Lock the exchange rate for slippage protection (expires in 5 minutes)
  try {
    await lockExchangeRate(id);
  } catch (err: unknown) {
    throw toExchangeRateUnavailableError(err);
  }

  // Create audit log for gift creation
  await createAuditLog({
    eventType: "gift_created",
    userId: senderId,
    giftId: id,
    amountNgn: input.amountNgn,
    amountUsdc,
    metadata: {
      recipientName: input.recipientName,
      unlockAt: input.unlockAt,
      paymentProvider: input.paymentProvider,
      recipientIsRegistered,
    },
  });

  // ── Side effects after the transaction commits ──────────────────────────────
  // These are intentionally fire-and-forget: a failure here leaves a retryable
  // record in the DB (gift is pending_payment) but does not corrupt gift state.

  // If recipient is unregistered, create an invitation and send SMS
  if (!recipientIsRegistered) {
    try {
      const invitationToken = await createGiftInvitation(
        id,
        recipientPhoneHash,
        input.recipientPhone
      );

      // Get sender name for the invitation SMS
      const { rows } = await pool.query<{ display_name: string }>(
        "SELECT display_name FROM users WHERE id = $1",
        [senderId]
      );
      const senderName = rows[0]?.display_name || "Someone";

      // Send invitation SMS (fire-and-forget to not block payment flow)
      sendGiftInvitation(input.recipientPhone, invitationToken, senderName).catch((err: unknown) =>
        console.error("[gift] sendGiftInvitation failed:", err)
      );
    } catch (err: unknown) {
      console.error("[gift] Failed to create/send invitation:", err);
      // Don't block gift creation on invitation failure — gift is already persisted
    }
  } else {
    // Registered recipient: send a deep-link SMS so they can open the gift directly
    try {
      const { rows: senderRows } = await pool.query<{ display_name: string }>(
        "SELECT display_name FROM users WHERE id = $1",
        [senderId]
      );
      const senderName = senderRows[0]?.display_name || "Someone";
      const claimToken = await issueClaimToken(id);

      sendClaimDeepLinkSms(input.recipientPhone, claimToken, senderName).catch((err: unknown) =>
        console.error("[gift] sendClaimDeepLinkSms failed:", err)
      );
    } catch (err: unknown) {
      console.error("[gift] Failed to send deep-link SMS:", err);
    }
  }

  // Send email notification if recipient email is available (optional field)
  if (input.recipientEmail) {
    issueClaimToken(id)
      .then((claimToken) => {
        sendGiftReceivedEmail(input.recipientEmail!, {
          recipientName: input.recipientName,
          unlockAt: new Date(input.unlockAt),
          claimToken,
        }).catch((err: unknown) => console.error("[email] gift_received failed:", err));
      })
      .catch((err: unknown) => console.error("[email] issueClaimToken failed:", err));
  }

  // International payments use Stripe embedded Payment Element — return the
  // PaymentIntent client secret instead of a hosted checkout URL.
  if (input.paymentProvider === "stripe") {
    const stripeCurrency = input.currency ?? "usd";
    let stripeAmountMinor: number;
    try {
      stripeAmountMinor = await lockStripeAmount(input.amountNgn, stripeCurrency);
    } catch (err: unknown) {
      throw toExchangeRateUnavailableError(err);
    }
    const intent = await getStripe().paymentIntents.create(
      {
        amount: stripeAmountMinor,
        currency: stripeCurrency,
        automatic_payment_methods: { enabled: true },
        metadata: { giftId: id, senderId, reference: paymentReference, currency: stripeCurrency },
      },
      { idempotencyKey: paymentReference }
    );
    await recordPaymentCurrency(id, stripeCurrency, stripeAmountMinor / 100);
    return { gift, paymentUrl: "", clientSecret: intent.client_secret ?? undefined };
  }

  let payment;
  try {
    payment = await initializePayment({
      email: `${senderId}@lumigift.app`, // placeholder; use real email from user record
      amountKobo: ngnToKobo(input.amountNgn),
      reference: paymentReference,
      callbackUrl: `${serverConfig.app.url}/api/payments/callback?giftId=${id}`,
      metadata: { giftId: id, senderId },
    });
  } catch (err: unknown) {
    // Paystack init failed after the gift row was persisted. The gift remains
    // in `pending_payment` and can be retried; surface a clear error to the
    // caller so the UI can prompt the user to try again.
    console.error("[gift] initializePayment failed:", err);
    throw new Error("Failed to initialize payment. Please try again.");
  }

  return { gift, paymentUrl: payment.authorizationUrl };
}

/**
 * Retrieves a gift by its unique ID.
 * Returns `null` for soft-deleted gifts — use {@link getDeletedGiftById} in
 * admin contexts where deleted records need to be inspected.
 *
 * @param id - The gift UUID.
 * @returns The {@link Gift} if found and not soft-deleted, or `null`.
 */
export async function getGiftById(id: string): Promise<Gift | null> {
  const gift = await findGiftById(id);
  if (!gift || gift.deletedAt) return null;
  return gift;
}

/**
 * Updates the status of a gift, enforcing valid state-machine transitions.
 *
 * @param id - The gift UUID.
 * @param status - The target {@link GiftStatus}.
 * @returns The updated {@link Gift}, or `null` if the gift does not exist.
 * @throws If the transition from the current status to `status` is not allowed.
 */
export async function updateGiftStatus(
  id: string,
  status: GiftStatus,
  auditMetadata?: Record<string, unknown>
): Promise<Gift | null> {
  const existing = await findGiftById(id);
  if (!existing) return null;
  assertValidTransition(existing.status, status);
  const previousStatus = existing.status;
  const gift = await transitionGiftStatus(id, status);
  if (!gift) return null;
  recordFunnelTransition(gift, previousStatus, status);

  // Publish the status change to Redis so SSE subscribers are notified in real
  // time (issue #272).  Publish is fire-and-forget — a failure must not break
  // the status update itself.
  redis
    .publish(
      giftStatusChannel(id),
      JSON.stringify({
        giftId: id,
        previousStatus,
        status,
        updatedAt: gift.updatedAt.toISOString(),
      })
    )
    .catch((err: unknown) => {
      // Log but do not propagate — Redis publish is non-critical for the core
      // gift-status update path.
      console.error("[gift.service] Redis publish failed for gift status change:", err);
    });

  // In-app notification centre (Issue #699). Best-effort; never blocks the update.
  if (status === "funded") {
    void recordInAppNotification(
      { phoneHash: gift.recipientPhoneHash },
      "gift_received",
      "You have received a gift on Lumigift.",
      id
    );
  } else if (status === "unlocked") {
    void recordInAppNotification(
      { phoneHash: gift.recipientPhoneHash },
      "gift_unlocked",
      "A gift you received is now unlocked and ready to claim.",
      id
    );
  }

  // Create audit log for status change
  const eventType =
    status === "funded"
      ? ("gift_funded" as const)
      : status === "claimed"
        ? ("gift_claimed" as const)
        : status === "cancelled"
          ? ("gift_cancelled" as const)
          : null;

  if (eventType) {
    await createAuditLog({
      eventType,
      userId: gift.senderId,
      giftId: id,
      amountNgn: gift.amountNgn,
      amountUsdc: gift.amountUsdc,
      metadata: {
        previousStatus,
        newStatus: status,
        ...auditMetadata,
      },
    });
  }

  // ── Referral reward credit on first successful gift funding ────────────────
  // When a referred user funds their first gift, credit the referrer with the
  // env-configurable reward amount. The referral service marks the reward as
  // `applied` idempotently and sends the referrer an email notification.
  // Failures here must never break the gift status update — log and continue.
  if (status === "funded") {
    try {
      await creditReferralOnFirstPayment(gift.senderId);
    } catch (err: unknown) {
      console.error("[gift.service] Referral reward credit failed:", err);
    }
  }

  return gift;
}

/**
 * Atomically transitions a gift from `fromStatus` to `toStatus`, guarding
 * against double-claim race conditions (issue #510).
 *
 * The Redis-based `claim-guard` lock is only a first-line defence — if Redis
 * is unavailable, multiple concurrent requests could otherwise all pass the
 * `gift.status === "unlocked"` check before any of them writes "claimed".
 * This function performs the compare-and-set as a single database statement
 * (`UPDATE gifts SET status = $toStatus WHERE id = $id AND status = $fromStatus`),
 * which is atomic across all serverless instances (issue #707).
 *
 * @returns The updated {@link Gift} on success, or `null` if the gift does
 *   not exist or its current status does not equal `fromStatus` (i.e. it was
 *   already claimed/transitioned by a concurrent request — callers should
 *   treat this as a 409 Conflict).
 */
export async function atomicTransitionGiftStatus(
  id: string,
  fromStatus: GiftStatus,
  toStatus: GiftStatus
): Promise<Gift | null> {
  const { rows } = await pool.query<Gift>(
    `UPDATE gifts
        SET status = $3, updated_at = NOW()
      WHERE id = $1 AND status = $2 AND deleted_at IS NULL
      RETURNING *`,
    [id, fromStatus, toStatus]
  );
  const gift = rows[0];
  if (!gift) return null;

  recordFunnelTransition(gift, fromStatus, toStatus);

  redis
    .publish(
      giftStatusChannel(id),
      JSON.stringify({
        giftId: id,
        previousStatus: fromStatus,
        status: toStatus,
        updatedAt: gift.updatedAt.toISOString(),
      })
    )
    .catch((err: unknown) => {
      console.error("[gift.service] Redis publish failed for gift status change:", err);
    });

  return gift;
}

/**
 * Returns all non-deleted gifts created by a given sender.
 *
 * @param senderId - The authenticated user's ID.
 * @returns An array of {@link Gift} objects, possibly empty.
 */
export async function getGiftsBySender(senderId: string): Promise<Gift[]> {
  return findGiftsBySender(senderId);
}

/** Removes sender-authored PII from gifts while preserving financial records. */
export async function redactGiftsForErasedSender(senderId: string): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE gifts
     SET recipient_name = 'Deleted user', recipient_email = NULL,
         message = NULL, media_url = NULL, updated_at = NOW()
     WHERE sender_id = $1 AND deleted_at IS NULL`,
    [senderId]
  );
  return rowCount ?? 0;
}

export interface GiftAnalyticsItem {
  id: string;
  amountNgn: number;
  status: GiftStatus;
  sentAt: Date;
  unlockAt: Date;
  claimedAt: Date | null;
}

export interface GiftAnalytics {
  totalGiftsSent: number;
  totalValueNgn: number;
  claimedGiftCount: number;
  claimRate: number;
  averageTimeToClaimMs: number | null;
  gifts: GiftAnalyticsItem[];
}

/** Returns sender-owned gift metrics and PII-free lifecycle details. */
export async function getGiftAnalyticsBySender(senderId: string): Promise<GiftAnalytics> {
  const sentGifts = (await findGiftsBySender(senderId)).filter((gift) =>
    ["funded", "locked", "unlocked", "claimed", "expired"].includes(gift.status)
  );
  const claimedGifts = sentGifts.filter((gift) => gift.status === "claimed");
  const totalGiftsSent = sentGifts.length;
  const claimedDurationMs = claimedGifts.map(
    (gift) => gift.updatedAt.getTime() - gift.createdAt.getTime()
  );

  return {
    totalGiftsSent,
    totalValueNgn: sentGifts.reduce((total, gift) => total + gift.amountNgn, 0),
    claimedGiftCount: claimedGifts.length,
    claimRate: totalGiftsSent === 0 ? 0 : (claimedGifts.length / totalGiftsSent) * 100,
    averageTimeToClaimMs:
      claimedDurationMs.length === 0
        ? null
        : claimedDurationMs.reduce((total, duration) => total + duration, 0) /
          claimedDurationMs.length,
    gifts: sentGifts
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((gift) => ({
        id: gift.id,
        amountNgn: gift.amountNgn,
        status: gift.status,
        sentAt: gift.createdAt,
        unlockAt: gift.unlockAt,
        claimedAt: gift.status === "claimed" ? gift.updatedAt : null,
      })),
  };
}

/** Paginated result for {@link getGiftsBySenderPaginated}. */
export interface GiftPage {
  gifts: Gift[];
  total: number;
  nextCursor: string | null;
}

/** Applies optional search/filter criteria to a gift (mirrors the indexed SQL predicates). */
function matchesFilters(gift: Gift, filters: GiftFilters = {}): boolean {
  if (filters.status && gift.status !== filters.status) return false;
  if (filters.from && gift.createdAt < filters.from) return false;
  if (filters.to && gift.createdAt > filters.to) return false;
  if (filters.q && !(gift.message ?? "").toLowerCase().includes(filters.q.toLowerCase())) {
    return false;
  }
  return true;
}

export interface GiftPageResult {
  gifts: Gift[];
  total: number;
  nextCursor: GiftCursorPosition | null;
}

/** Offset-based paginated result for {@link getGiftsBySenderPage}. */
export interface GiftPageOffset {
  data: Gift[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/**
 * Returns a cursor-paginated page of gifts for a sender, sorted by creation
 * date descending (newest first).
 *
 * @param senderId - The authenticated user's ID.
 * @param cursor - The snapshot and last-item position from the previous page,
 *   or `null` for the first page.
 * @param limit - Maximum number of gifts to return per page.
 * @returns A {@link GiftPage} containing the gifts, total count, and next cursor.
 */
export async function getGiftsBySenderPaginated(
  senderId: string,
  cursor: GiftCursorPosition | null,
  limit: number,
  filters?: GiftFilters
): Promise<GiftPageResult> {
  const snapshotAt = cursor ? new Date(cursor.snapshotAt) : new Date();
  const all = (await findGiftsBySender(senderId))
    .filter((g) => matchesFilters(g, filters))
    .filter((g) => g.createdAt <= snapshotAt)
    .sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    );

  const remaining = cursor
    ? all.filter((gift) => {
        const createdAt = gift.createdAt.getTime();
        const cursorCreatedAt = Date.parse(cursor.createdAt);
        return (
          createdAt < cursorCreatedAt || (createdAt === cursorCreatedAt && gift.id < cursor.id)
        );
      })
    : all;
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const page = remaining.slice(0, safeLimit);
  const hasNextPage = remaining.length > safeLimit;
  const lastGift = page[page.length - 1];
  const nextCursor =
    hasNextPage && lastGift
      ? {
          snapshotAt: snapshotAt.toISOString(),
          createdAt: lastGift.createdAt.toISOString(),
          id: lastGift.id,
        }
      : null;

  return { gifts: page, total: all.length, nextCursor };
}

/**
 * Returns an offset-paginated page of gifts for a sender, sorted newest first.
 * Max limit is capped at 100 to prevent abuse.
 *
 * @param senderId - The authenticated user's ID.
 * @param page - 1-based page number (default 1).
 * @param limit - Items per page, max 100 (default 10).
 * @returns A {@link GiftPageOffset} with data, total, page, limit, totalPages.
 */
export async function getGiftsBySenderPage(
  senderId: string,
  page: number,
  limit: number,
  filters?: GiftFilters
): Promise<GiftPageOffset> {
  const safePage = Math.max(1, page);
  const safeLimit = Math.min(100, Math.max(1, limit));
  const all = (await findGiftsBySender(senderId))
    .filter((g) => matchesFilters(g, filters))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const offset = (safePage - 1) * safeLimit;
  const data = all.slice(offset, offset + safeLimit);
  const total = all.length;
  const totalPages = Math.ceil(total / safeLimit) || 1;

  return { data, total, page: safePage, limit: safeLimit, totalPages };
}

/**
 * Returns all non-deleted gifts where the recipient's phone number matches `phone`.
 *
 * @param phone - E.164-formatted recipient phone number.
 * @returns An array of {@link Gift} objects, possibly empty.
 */
export async function getGiftsByRecipient(phone: string): Promise<Gift[]> {
  const hash = hashPhone(phone);
  return findGiftsByRecipientHash(hash);
}

/**
 * Cancels a gift by transitioning it to `"cancelled"`.
 *
 * Goes through {@link updateGiftStatus} so the state machine is enforced and a
 * `gift_cancelled` audit entry is written. Callers should check eligibility
 * first (see `cancellation.service.ts`).
 *
 * @param id - The gift UUID.
 * @param refundStatus - Refund progress to record on the gift.
 * @returns The updated {@link Gift}, or `null` if the gift does not exist.
 * @throws If the gift's current status cannot transition to `"cancelled"`.
 */
export async function cancelGift(
  id: string,
  refundStatus: RefundStatus = "not_required",
  reasonCode?: number
): Promise<Gift | null> {
  const gift =
    reasonCode === undefined
      ? await updateGiftStatus(id, "cancelled")
      : await updateGiftStatus(id, "cancelled", { reasonCode });
  if (!gift) return null;
  const { rows } = await pool.query<Gift>(
    `UPDATE gifts
        SET cancelled_at = NOW(), refund_status = $2, updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [id, refundStatus]
  );
  return rows[0] ?? null;
}

/**
 * Soft-deletes a gift by setting its `deletedAt` timestamp.
 * The row is preserved for audit and potential refund processing.
 * An audit log entry is created on every soft-delete.
 *
 * Callers should NOT use {@link cancelGift} followed by this — soft-delete
 * is a separate lifecycle event from cancellation.
 *
 * @param id - The gift UUID.
 * @param deletedBy - The user ID performing the deletion (for audit trail).
 * @returns The updated {@link Gift}, or `null` if the gift does not exist or is
 *   already soft-deleted.
 */
export async function softDeleteGift(id: string, deletedBy: string): Promise<Gift | null> {
  const { rows } = await pool.query<Gift>(
    `UPDATE gifts
        SET deleted_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING *`,
    [id]
  );
  const gift = rows[0];
  if (!gift) return null;

  // Audit log — required for financial compliance
  await createAuditLog({
    eventType: "gift_cancelled",
    userId: deletedBy,
    giftId: id,
    amountNgn: gift.amountNgn,
    amountUsdc: gift.amountUsdc,
    metadata: {
      action: "soft_delete",
      previousStatus: gift.status,
      deletedAt: gift.deletedAt.toISOString(),
    },
  });

  return gift;
}

/**
 * Retrieves a gift by ID regardless of its soft-delete status.
 * Intended for admin use only — regular callers should use {@link getGiftById}.
 *
 * @param id - The gift UUID.
 * @returns The {@link Gift} (including soft-deleted), or `null` if not found.
 */
export async function getDeletedGiftById(id: string): Promise<Gift | null> {
  return findGiftById(id);
}

/**
 * Hard-deletes gifts that were soft-deleted before `retentionCutoff`.
 * Intended to be called by a scheduled cron job after the data-retention
 * window (e.g. 7 years) has expired.
 *
 * @param retentionCutoff - Gifts soft-deleted before this date will be removed.
 * @returns The number of records hard-deleted.
 */
export async function hardDeleteExpiredGifts(retentionCutoff: Date): Promise<number> {
  const { rowCount } = await pool.query(
    `DELETE FROM gifts WHERE deleted_at IS NOT NULL AND deleted_at < $1`,
    [retentionCutoff]
  );
  return rowCount ?? 0;
}

/**
 * Stores the Stellar transaction hash of the claim operation on the gift record.
 * Called after a successful USDC transfer to the recipient.
 *
 * @param id - The gift UUID.
 * @param txHash - The Stellar transaction hash (64-character hex string).
 * @returns The updated {@link Gift}, or `null` if the gift does not exist.
 */
export async function storeClaimTxHash(id: string, txHash: string): Promise<Gift | null> {
  const { rows } = await pool.query<Gift>(
    `UPDATE gifts
        SET claim_tx_hash = $2, updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [id, txHash]
  );
  return rows[0] ?? null;
}

/**
 * Retrieves a non-deleted gift by its on-chain Soroban contract ID.
 *
 * @param contractId - The deployed escrow contract address (C…).
 * @returns The matching {@link Gift}, or `null` if not found or soft-deleted.
 */
export async function getGiftByContractId(contractId: string): Promise<Gift | null> {
  const { rows } = await pool.query<Gift>(
    `SELECT * FROM gifts WHERE contract_id = $1 AND deleted_at IS NULL LIMIT 1`,
    [contractId]
  );
  return rows[0] ?? null;
}

/**
 * Updates a gift's status only if the transition is valid.
 * Unlike {@link updateGiftStatus}, this is idempotent: if the gift is already
 * in `status` the call is a no-op rather than throwing.
 *
 * @param id - The gift UUID.
 * @param status - The target {@link GiftStatus}.
 * @returns The updated {@link Gift}, or `null` if the gift does not exist.
 */
export async function updateGiftStatusIdempotent(
  id: string,
  status: GiftStatus
): Promise<Gift | null> {
  const gift = await findGiftById(id);
  if (!gift) return null;
  if (gift.status === status) return gift; // already in target state — no-op
  try {
    return await updateGiftStatus(id, status);
  } catch {
    // Transition not allowed from current state — log and skip
    console.warn(
      `[gift.service] idempotent update skipped: "${gift.status}" → "${status}" for gift ${id}`
    );
    return gift;
  }
}

/**
 * Returns all non-deleted gifts matching a given status.
 */
export async function getGiftsByStatus(status: GiftStatus): Promise<Gift[]> {
  const { rows } = await pool.query<Gift>(
    `SELECT * FROM gifts WHERE status = $1 AND deleted_at IS NULL`,
    [status]
  );
  return rows;
}

/**
 * Evaluates whether a gift's unlock time has been reached using the canonical inclusive rule.
 *
 * Boundary semantics (strictly aligned with Soroban contract `contracts/escrow/src/lib.rs`):
 * - `now < unlockAt`:  Locked (`false`)
 * - `now >= unlockAt`: Unlocked (`true`) — a claim is valid exactly at `unlockAt`.
 *
 * On-chain Soroban contract logic:
 *   `if env.ledger().timestamp() < unlock_time { return Err(EscrowError::StillLocked); }`
 *
 * @param gift - An object containing the `unlockAt` date (or date string/timestamp).
 * @param now  - Reference date for evaluation (defaults to current system time).
 * @returns `true` if `now >= unlockAt` (inclusive), `false` otherwise.
 */
export function isGiftUnlocked(
  gift: { unlockAt: Date | string | number },
  now: Date | number = new Date()
): boolean {
  const unlockMs = new Date(gift.unlockAt).getTime();
  const nowMs = typeof now === "number" ? now : now.getTime();
  return nowMs >= unlockMs;
}

// ─── Explore page ─────────────────────────────────────────────────────────────

export interface PublicGiftPage {
  gifts: PublicGiftCard[];
  nextCursor: string | null;
  total: number;
}

/**
 * A sanitised gift card safe for the public explore page.
 * Amount and recipient identity fields are intentionally omitted.
 */
export interface PublicGiftCard {
  id: string;
  occasion: string;
  /** Truncated to 120 characters. */
  message: string;
  unlockAt: Date;
  createdAt: Date;
}

/**
 * Returns a paginated list of public gift cards for the explore page.
 * No PII is included — amount, phone, email, and real name are stripped.
 *
 * @param cursor - ID of the last seen gift for cursor-based pagination.
 * @param limit  - Page size (max 50).
 */
export async function getPublicGifts(cursor?: string | null, limit = 20): Promise<PublicGiftPage> {
  const pageSize = Math.min(limit, 50);

  // Filter: only public, funded/locked/unlocked gifts are featured
  const publicStatuses: GiftStatus[] = ["funded", "locked", "unlocked", "claimed"];
  let all = [...gifts.values()]
    .filter((g) => g.isPublic && publicStatuses.includes(g.status))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const startIndex = cursor ? all.findIndex((g) => g.id === cursor) + 1 : 0;
  const slice = all.slice(startIndex, startIndex + pageSize);

  return {
    gifts: slice.map((g) => ({
      id: g.id,
      occasion: g.message ? "Custom" : "Gift",
      // Truncate message to 120 chars; never expose full text
      message: g.message ? g.message.slice(0, 120) : "",
      unlockAt: g.unlockAt,
      createdAt: g.createdAt,
    })),
    nextCursor: slice.length === pageSize ? slice[slice.length - 1].id : null,
    total: all.length,
  };
}

/**
 * Removes a gift from the public explore page (admin moderation, issue #702).
 * Sets isPublic to false without affecting gift status.
 */
export async function removeGiftFromExplore(giftId: string): Promise<boolean> {
  const gift = gifts.get(giftId);
  if (!gift) return false;
  gifts.set(giftId, { ...gift, isPublic: false, updatedAt: new Date() });
  return true;
}

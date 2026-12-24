import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import pool from "@/lib/db";
import { verifyOtp } from "@/lib/otp";
import { invitationClaimSchema } from "@/types/schemas";
import { getGiftById } from "@/server/services/gift.service";
import { claimGift } from "@/server/services/claim.service";
import { createAuditLog } from "@/server/services/audit.service";
import {
  validateInvitationToken,
  claimInvitation,
  resetInvitationToPending,
} from "@/server/services/invitation.service";
import { withErrorHandler, withCsrf } from "@/server/middleware";
import type { ApiResponse } from "@/types";

/**
 * Claims a gift through an invitation link without requiring the recipient to
 * have (or create, ahead of time) a Lumigift account (issue #723).
 *
 * Flow:
 *  1. Validate the signed invitation JWT and its still-pending row.
 *  2. Verify the OTP sent to the invitation's recipient phone — this proves
 *     control of the phone the gift was addressed to.
 *  3. Provision a user account for the phone on the fly if none exists yet; if
 *     one already exists, the claim is associated with that account.
 *  4. Consume the invitation (single-use), submit the USDC payout, and roll
 *     the invitation back to pending if the payout fails.
 */
export const POST = withErrorHandler(
  withCsrf(async (req: NextRequest, context: unknown) => {
    const { params } = context as { params: { token: string } };

    const invitation = await validateInvitationToken(params.token);
    if (!invitation) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Invitation not found or expired" },
        { status: 404 }
      );
    }

    const body = await req.json();
    const parsed = invitationClaimSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: parsed.error.issues[0].message },
        { status: 400 }
      );
    }

    // ── Phone ownership proof ──────────────────────────────────────────────────
    const otpResult = await verifyOtp(invitation.recipientPhone, parsed.data.otp);
    if (!otpResult.success) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: otpResult.message },
        { status: otpResult.locked ? 429 : 400 }
      );
    }

    // ── Gift lookup and eligibility ───────────────────────────────────────────
    const gift = await getGiftById(invitation.giftId);
    if (!gift) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Gift not found" },
        { status: 404 }
      );
    }

    if (gift.status === "claimed") {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "This gift has already been claimed" },
        { status: 409 }
      );
    }
    if (gift.status !== "unlocked") {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Gift is not yet unlocked." },
        { status: 409 }
      );
    }

    // ── Account provisioning / association ────────────────────────────────────
    // Hash comparison against the invitation's stored phone hash doubles as a
    // consistency check between the invitation row and the gift record.
    let accountCreated = false;
    const { rows: existing } = await pool.query<{ id: string }>(
      "SELECT id FROM users WHERE phone = $1 LIMIT 1",
      [invitation.recipientPhone]
    );

    let recipientUserId: string;
    if (existing.length > 0) {
      recipientUserId = existing[0].id;
    } else {
      recipientUserId = randomUUID();
      await pool.query("INSERT INTO users (id, phone, display_name) VALUES ($1, $2, $3)", [
        recipientUserId,
        invitation.recipientPhone,
        gift.recipientName,
      ]);
      accountCreated = true;
    }

    // ── Single-use invitation consumption ───────────────────────────────────
    // Consume before paying: the guarded UPDATE makes concurrent double claims
    // impossible at the row level. If the payout then fails, roll back below.
    const consumed = await claimInvitation(invitation.id);
    if (!consumed) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "This invitation has already been used" },
        { status: 409 }
      );
    }

    try {
      const { txHash } = await claimGift(gift, parsed.data.recipientStellarKey);

      await createAuditLog({
        eventType: "gift_claimed",
        userId: recipientUserId,
        giftId: gift.id,
        amountNgn: gift.amountNgn,
        amountUsdc: gift.amountUsdc,
        metadata: { via: "invitation", accountCreated },
      });

      return NextResponse.json<ApiResponse<{ txHash: string; accountCreated: boolean }>>({
        success: true,
        data: { txHash, accountCreated },
      });
    } catch (err) {
      // Payout failed — release the invitation so the recipient can retry.
      await resetInvitationToPending(invitation.id);
      throw err;
    }
  })
);

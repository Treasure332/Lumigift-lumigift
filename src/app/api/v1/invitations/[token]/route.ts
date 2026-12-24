import { NextRequest, NextResponse } from "next/server";
import { validateInvitationToken } from "@/server/services/invitation.service";
import { getGiftById } from "@/server/services/gift.service";
import { maskPhone } from "@/lib/phone";
import { withErrorHandler } from "@/server/middleware";
import type { ApiResponse } from "@/types";

/**
 * Public claim-page data for an invitation link (issue #723).
 *
 * The signed JWT in the URL is validated first; only then are the gift's public
 * claim fields (name, amount, message, unlock date, status) returned together
 * with the masked recipient phone so the recipient can see where the OTP will
 * be sent. No phone hash, sender ID or phone plaintext ever leaves the server.
 */
export const GET = withErrorHandler(async (_req: NextRequest, context: unknown) => {
  const { params } = context as { params: { token: string } };

  const invitation = await validateInvitationToken(params.token);
  if (!invitation) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Invitation not found or expired" },
      { status: 404 }
    );
  }

  const gift = await getGiftById(invitation.giftId);
  if (!gift) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Gift not found" },
      { status: 404 }
    );
  }

  return NextResponse.json<
    ApiResponse<{
      giftId: string;
      recipientName: string;
      amountNgn: number;
      message?: string;
      unlockAt: string;
      status: string;
      expiresAt: string;
      maskedPhone: string;
    }>
  >({
    success: true,
    data: {
      giftId: gift.id,
      recipientName: gift.recipientName,
      amountNgn: gift.amountNgn,
      message: gift.message,
      unlockAt: gift.unlockAt.toISOString(),
      status: gift.status,
      expiresAt: invitation.expiresAt.toISOString(),
      maskedPhone: maskPhone(invitation.recipientPhone),
    },
  });
});

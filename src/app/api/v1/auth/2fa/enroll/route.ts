/**
 * POST /api/v1/auth/2fa/enroll — start TOTP enrollment (issue #635).
 *
 * Returns the secret (for manual entry), the otpauth:// URI and a QR code SVG.
 * 2FA is NOT active until the user confirms a code via POST /2fa/verify.
 * The response carries a secret, so it is never cached.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { withAuth, withCsrf, withErrorHandler, rateLimit } from "@/server/middleware";
import { beginEnrollment } from "@/server/services/two-factor.service";

export const POST = withErrorHandler(
  withAuth(
    withCsrf(async (_req: NextRequest) => {
      const session = await getServerSession(authOptions);
      const user = session!.user as { id: string; phone?: string };

      if (!rateLimit(`2fa:enroll:${user.id}`, 10, 10 * 60 * 1000)) {
        return NextResponse.json(
          { success: false, error: "Too many attempts. Please try again later.", code: "RATE_LIMIT_EXCEEDED" },
          { status: 429 }
        );
      }

      const enrollment = await beginEnrollment(user.id, user.phone ?? user.id);
      const res = NextResponse.json({ success: true, data: enrollment });
      res.headers.set("Cache-Control", "private, no-store");
      return res;
    })
  )
);

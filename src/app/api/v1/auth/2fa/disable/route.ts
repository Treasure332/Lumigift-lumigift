/**
 * POST /api/v1/auth/2fa/disable — turn 2FA off (issue #635).
 *
 * Re-authentication: requires a currently valid 6-digit code or an unused
 * recovery code, so a hijacked session cannot silently remove the second
 * factor. Body: `{ code }`.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { withAuth, withCsrf, withErrorHandler } from "@/server/middleware";
import { AppError } from "@/server/errors";
import { disableTwoFactor } from "@/server/services/two-factor.service";

const bodySchema = z.object({ code: z.string().trim().min(6).max(32) });

export const POST = withErrorHandler(
  withAuth(
    withCsrf(async (req: NextRequest) => {
      const session = await getServerSession(authOptions);
      const user = session!.user as { id: string };

      const parsed = bodySchema.safeParse(await req.json().catch(() => null));
      if (!parsed.success) {
        throw new AppError("VALIDATION_ERROR", "Enter a code from your authenticator app or a recovery code.", 400);
      }

      await disableTwoFactor(user.id, parsed.data.code);
      const res = NextResponse.json({ success: true, data: { enabled: false } });
      res.headers.set("Cache-Control", "private, no-store");
      return res;
    })
  )
);

/**
 * POST /api/v1/auth/2fa/verify — confirm enrollment with the first 6-digit code
 * (issue #635). Turns 2FA on and returns the 10 single-use recovery codes —
 * the only time they are ever shown. Body: `{ code }`.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { withAuth, withCsrf, withErrorHandler } from "@/server/middleware";
import { AppError } from "@/server/errors";
import { confirmEnrollment } from "@/server/services/two-factor.service";

const bodySchema = z.object({ code: z.string().trim().regex(/^\d{6}$/) });

export const POST = withErrorHandler(
  withAuth(
    withCsrf(async (req: NextRequest) => {
      const session = await getServerSession(authOptions);
      const user = session!.user as { id: string };

      const parsed = bodySchema.safeParse(await req.json().catch(() => null));
      if (!parsed.success) {
        throw new AppError("VALIDATION_ERROR", "Enter the 6-digit code from your authenticator app.", 400);
      }

      const recoveryCodes = await confirmEnrollment(user.id, parsed.data.code);
      const res = NextResponse.json({ success: true, data: { enabled: true, recoveryCodes } });
      res.headers.set("Cache-Control", "private, no-store");
      return res;
    })
  )
);

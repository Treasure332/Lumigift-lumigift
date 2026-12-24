/**
 * GET /api/v1/auth/2fa — two-factor status for the signed-in user (issue #635).
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { withAuth, withErrorHandler } from "@/server/middleware";
import { getTwoFactorStatus } from "@/server/services/two-factor.service";

export const GET = withErrorHandler(
  withAuth(async (_req: NextRequest) => {
    const session = await getServerSession(authOptions);
    const user = session!.user as { id: string };
    const status = await getTwoFactorStatus(user.id);
    const res = NextResponse.json({ success: true, data: status });
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  })
);

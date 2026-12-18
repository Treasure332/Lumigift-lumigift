import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { withAuth, withErrorHandler } from "@/server/middleware";
import { countPendingClaims } from "@/server/services/claim-discovery.service";
import type { ApiResponse } from "@/types";

/**
 * GET /api/v1/gifts/pending-claims — number of funded gifts addressed to the
 * signed-in user's phone that are still waiting to be claimed (Issue #634).
 *
 * Powers the badge on the navbar's Dashboard link. The response is specific to
 * the caller, so it is `private, no-store` on the wire; the client caches it
 * for 5 minutes (see `usePendingClaims`).
 */
export const GET = withErrorHandler(
  withAuth(async (_req: NextRequest) => {
    const session = await getServerSession(authOptions);
    const phone = (session?.user as { phone?: string } | undefined)?.phone;

    // A session without a phone cannot have any gifts addressed to it.
    const count = phone ? await countPendingClaims(phone) : 0;

    const res = NextResponse.json<ApiResponse<{ count: number }>>({
      success: true,
      data: { count },
    });
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  })
);

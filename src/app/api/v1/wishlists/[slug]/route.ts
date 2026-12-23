import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { withErrorHandler, withCsrf, validateBody } from "@/server/middleware";
import {
  getWishlist,
  setWishlistVisibility,
  setWishlistVisibilitySchema,
} from "@/server/services/wishlist.service";
import type { Wishlist } from "@/server/services/wishlist.service";
import type { ApiResponse } from "@/types";

/** GET /api/v1/wishlists/:slug — public wish details with fulfilled/unfulfilled status. */
export const GET = withErrorHandler(async (_req: NextRequest, context: unknown) => {
  const { params } = context as { params: { slug: string } };
  const wishlist = await getWishlist(params.slug);
  if (!wishlist) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Wishlist not found" },
      { status: 404 }
    );
  }
  return NextResponse.json<ApiResponse<Wishlist>>({ success: true, data: wishlist });
});

/**
 * PATCH /api/v1/wishlists/:slug — owner publishes (`isPublic: true`) or revokes
 * (`isPublic: false`) the public link. The response carries the current slug,
 * which changes on every publish-from-private and on every revoke.
 */
export const PATCH = withErrorHandler(
  withCsrf(async (req: NextRequest, context: unknown) => {
    const session = await getServerSession(authOptions);
    const userId = (session?.user as { id?: string } | undefined)?.id;
    if (!userId) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const { params } = context as { params: { slug: string } };
    const validation = await validateBody(req, setWishlistVisibilitySchema);
    if (!validation.success) return validation.response;

    const wishlist = await setWishlistVisibility(params.slug, userId, validation.data);
    if (!wishlist) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Wishlist not found" },
        { status: 404 }
      );
    }
    return NextResponse.json<ApiResponse<Wishlist>>({ success: true, data: wishlist });
  })
);

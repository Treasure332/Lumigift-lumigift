import { NextRequest, NextResponse } from "next/server";
import { setPrivateNoStore } from "@/lib/cache";
import { updateGiftTemplateSchema, type AdminGiftTemplate } from "@/lib/giftTemplates";
import { AppError, ERROR_CODES, rateLimit, withCsrf, withErrorHandler } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import { archiveGiftTemplate, updateGiftTemplate } from "@/server/services/gift-template.service";
import type { ApiResponse } from "@/types";

type RouteContext = { params: Promise<{ id: string }> };

function rateLimited(userId: string): boolean {
  return !rateLimit(`admin:${userId}`, 60, 60_000);
}

export const PATCH = withErrorHandler(
  withCsrf(async (req: NextRequest, context: unknown) => {
    const auth = await requireAdmin();
    if (auth instanceof NextResponse) return auth;
    if (rateLimited(auth.userId)) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Too many requests", code: "RATE_LIMITED" },
        { status: 429 }
      );
    }

    const { id } = await (context as RouteContext).params;
    const body: unknown = await req.json().catch(() => null);
    const parsed = updateGiftTemplateSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        parsed.error.issues[0]?.message ?? "Invalid template update",
        400
      );
    }

    const template = await updateGiftTemplate(id, parsed.data);
    if (!template) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Template not found", 404);
    }

    return setPrivateNoStore(
      NextResponse.json<ApiResponse<AdminGiftTemplate>>({ success: true, data: template })
    );
  })
);

export const DELETE = withErrorHandler(
  withCsrf(async (_req: NextRequest, context: unknown) => {
    const auth = await requireAdmin();
    if (auth instanceof NextResponse) return auth;
    if (rateLimited(auth.userId)) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Too many requests", code: "RATE_LIMITED" },
        { status: 429 }
      );
    }

    const { id } = await (context as RouteContext).params;
    const template = await archiveGiftTemplate(id);
    if (!template) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Template not found", 404);
    }

    return setPrivateNoStore(
      NextResponse.json<ApiResponse<AdminGiftTemplate>>({ success: true, data: template })
    );
  })
);

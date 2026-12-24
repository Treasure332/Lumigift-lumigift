import { NextRequest, NextResponse } from "next/server";
import { setPrivateNoStore } from "@/lib/cache";
import { createGiftTemplateSchema, type AdminGiftTemplate } from "@/lib/giftTemplates";
import { requireAdmin } from "@/server/middleware/admin";
import { AppError, ERROR_CODES, rateLimit, withCsrf, withErrorHandler } from "@/server/middleware";
import {
  createGiftTemplate,
  listGiftTemplatesForAdmin,
} from "@/server/services/gift-template.service";
import type { ApiResponse } from "@/types";

export const GET = withErrorHandler(async (req: NextRequest) => {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;
  if (!rateLimit(`admin:${auth.userId}`, 60, 60_000)) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Too many requests", code: "RATE_LIMITED" },
      { status: 429 }
    );
  }

  const includeArchived = new URL(req.url).searchParams.get("includeArchived") === "true";
  const templates = await listGiftTemplatesForAdmin(includeArchived);
  return setPrivateNoStore(
    NextResponse.json<ApiResponse<AdminGiftTemplate[]>>({ success: true, data: templates })
  );
});

export const POST = withErrorHandler(
  withCsrf(async (req: NextRequest) => {
    const auth = await requireAdmin();
    if (auth instanceof NextResponse) return auth;
    if (!rateLimit(`admin:${auth.userId}`, 60, 60_000)) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Too many requests", code: "RATE_LIMITED" },
        { status: 429 }
      );
    }

    const body: unknown = await req.json().catch(() => null);
    const parsed = createGiftTemplateSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        parsed.error.issues[0]?.message ?? "Invalid template",
        400
      );
    }

    return setPrivateNoStore(
      NextResponse.json<ApiResponse<AdminGiftTemplate>>(
        { success: true, data: await createGiftTemplate(parsed.data) },
        { status: 201 }
      )
    );
  })
);

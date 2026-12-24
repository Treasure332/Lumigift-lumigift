import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { withAuth, withCsrf, withErrorHandler, AppError, ERROR_CODES } from "@/server/middleware";
import {
  getBusinessApplication,
  submitBusinessApplication,
  type BusinessApplication,
} from "@/server/services/business.service";
import type { ApiResponse } from "@/types";

const applicationSchema = z.object({
  companyName: z.string().trim().min(2).max(160),
  registrationNumber: z.string().trim().min(2).max(80),
  contactEmail: z.string().trim().email().max(254),
  billingInfo: z.object({
    billingName: z.string().trim().min(2).max(160),
    address: z.string().trim().min(3).max(240),
    city: z.string().trim().min(2).max(120),
    country: z.string().trim().min(2).max(120),
    taxId: z.string().trim().max(80).optional(),
  }),
});

export const GET = withErrorHandler(
  withAuth(async (_req: NextRequest) => {
    const session = await getServerSession(authOptions);
    const userId = (session!.user as { id: string }).id;
    const application = await getBusinessApplication(userId);

    return NextResponse.json<ApiResponse<BusinessApplication | null>>({
      success: true,
      data: application,
    });
  })
);

export const POST = withErrorHandler(
  withCsrf(
    withAuth(async (req: NextRequest) => {
      const session = await getServerSession(authOptions);
      const userId = (session!.user as { id: string }).id;

      let body: unknown;
      try {
        body = await req.json();
      } catch {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON body", 400);
      }

      const parsed = applicationSchema.safeParse(body);
      if (!parsed.success) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          parsed.error.issues[0]?.message ?? "Invalid application",
          400
        );
      }

      const application = await submitBusinessApplication(userId, parsed.data);
      return NextResponse.json<ApiResponse<BusinessApplication>>(
        { success: true, data: application },
        { status: 201 }
      );
    })
  )
);

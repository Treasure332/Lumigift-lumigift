import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { sendBusinessWelcomeEmail } from "@/lib/email";
import { withErrorHandler, withCsrf, AppError, ERROR_CODES } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import {
  getAccountManagerContact,
  listBusinessApplications,
  reviewBusinessApplication,
  type BusinessApplication,
} from "@/server/services/business.service";
import type { ApiResponse } from "@/types";

const reviewSchema = z.object({
  applicationId: z.string().uuid(),
  action: z.enum(["approved", "rejected"]),
  rejectionReason: z.string().trim().max(500).optional(),
});

export const GET = withErrorHandler(async (_req: NextRequest) => {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;

  const applications = await listBusinessApplications();
  return NextResponse.json<ApiResponse<BusinessApplication[]>>({
    success: true,
    data: applications,
  });
});

export const POST = withErrorHandler(
  withCsrf(async (req: NextRequest) => {
    const auth = await requireAdmin();
    if (auth instanceof NextResponse) return auth;

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON body", 400);
    }

    const parsed = reviewSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        parsed.error.issues[0]?.message ?? "Invalid review",
        400
      );
    }

    if (parsed.data.action === "rejected" && !parsed.data.rejectionReason) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "A rejection reason is required", 400);
    }

    const application = await reviewBusinessApplication(
      parsed.data.applicationId,
      auth.userId,
      parsed.data.action,
      parsed.data.rejectionReason
    );
    if (!application) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Pending application not found", 404);
    }

    let emailWarning: string | undefined;
    if (application.status === "approved") {
      try {
        const manager = getAccountManagerContact();
        await sendBusinessWelcomeEmail(application.contactEmail, {
          companyName: application.companyName,
          managerName: manager.name,
          managerEmail: manager.email,
          managerPhone: manager.phone,
        });
      } catch (error) {
        console.error("[admin/business-applications] welcome email failed", {
          applicationId: application.id,
          error,
        });
        emailWarning = "Account approved, but the welcome email could not be sent.";
      }
    }

    return NextResponse.json({
      success: true,
      data: application,
      ...(emailWarning ? { warning: emailWarning } : {}),
    });
  })
);

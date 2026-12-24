/**
 * GET  /api/v1/support/cases/:caseReference — Fetch one of the user's cases (marks replies read)
 * POST /api/v1/support/cases/:caseReference — Add a user message to the case thread
 *
 * Issue #347 — In-app chat support widget.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  withAuth,
  withErrorHandler,
  AppError,
  ERROR_CODES,
  validateBody,
} from "@/server/middleware";
import {
  addSupportCaseMessage,
  getSupportCase,
  markSupportCaseRead,
  reassignSupportCase,
} from "@/server/services/support.service";
import { reassignSupportCaseSchema, supportMessageSchema } from "@/types/schemas";
import type { ApiResponse, SupportCase } from "@/types";

type Context = { params: Promise<{ caseReference: string }> };

async function getOwnedCase(context: unknown): Promise<SupportCase> {
  const session = await getServerSession(authOptions);
  const userId = (session!.user as { id: string }).id;
  const { caseReference } = await (context as Context).params;

  const supportCase = getSupportCase(caseReference);
  if (!supportCase || supportCase.userId !== userId) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Support case not found", 404);
  }
  return supportCase;
}

export const GET = withErrorHandler(
  withAuth(async (_req: NextRequest, context?: unknown) => {
    const supportCase = await getOwnedCase(context);
    markSupportCaseRead(supportCase.caseReference);
    return NextResponse.json<ApiResponse<SupportCase>>({ success: true, data: supportCase });
  })
);

/** Body: `{ body: string }` */
export const POST = withErrorHandler(
  withAuth(async (req: NextRequest, context?: unknown) => {
    const supportCase = await getOwnedCase(context);
    const parsed = await validateBody(req, supportMessageSchema);
    if (!parsed.success) return parsed.response;

    const updated = addSupportCaseMessage(supportCase.caseReference, "user", parsed.data.body);
    return NextResponse.json<ApiResponse<SupportCase>>(
      { success: true, data: updated! },
      { status: 201 }
    );
  })
);

/** Body: `{ agentId: string }` — agent/admin reassignment of a support case. */
export const PATCH = withErrorHandler(
  withAuth(async (req: NextRequest, context?: unknown) => {
    const session = await getServerSession(authOptions);
    const role = (session!.user as { role?: string }).role;
    if (role !== "support" && role !== "admin") {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Only support agents can reassign cases", 403);
    }

    const { caseReference } = await (context as Context).params;
    const parsed = await validateBody(req, reassignSupportCaseSchema);
    if (!parsed.success) return parsed.response;

    if (!getSupportCase(caseReference)) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Support case not found", 404);
    }

    const updated = reassignSupportCase(caseReference, parsed.data.agentId);
    return NextResponse.json<ApiResponse<SupportCase>>({ success: true, data: updated! });
  })
);

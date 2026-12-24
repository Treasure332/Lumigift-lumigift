/**
 * POST /api/v1/admin/support/:caseReference — Post an agent reply to a support case
 *
 * Admin-only. Issue #347 — In-app chat support widget.
 */
import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, AppError, ERROR_CODES, validateBody } from "@/server/middleware";
import { requireAdmin } from "@/server/middleware/admin";
import { addSupportCaseMessage } from "@/server/services/support.service";
import { createAuditLog } from "@/server/services/audit.service";
import { supportMessageSchema } from "@/types/schemas";
import type { ApiResponse, SupportCase } from "@/types";

/** Body: `{ body: string }` */
export const POST = withErrorHandler(async (req: NextRequest, context?: unknown) => {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;

  const { caseReference } = await (context as { params: Promise<{ caseReference: string }> })
    .params;
  const parsed = await validateBody(req, supportMessageSchema);
  if (!parsed.success) return parsed.response;
  const messageBody = parsed.data.body;
  const updated = addSupportCaseMessage(caseReference, "agent", messageBody);
  if (!updated) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Support case not found", 404);
  }

  await createAuditLog({
    actor: auth.userId,
    action: "support_case_reply",
    resourceType: "support_case",
    resourceId: caseReference,
    metadata: {
      messagePreview: messageBody.slice(0, 200),
    },
  });

  return NextResponse.json<ApiResponse<SupportCase>>({ success: true, data: updated });
});

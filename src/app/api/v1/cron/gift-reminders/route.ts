import { NextRequest, NextResponse } from "next/server";
import { processGiftClaimReminders } from "@/server/services/gift-reminder.service";
import { isAuthorizedCronRequest } from "@/server/cron-auth";
import { withErrorHandler } from "@/server/middleware";
import { requestLogger, getCorrelationId } from "@/lib/logger";
import type { ApiResponse } from "@/types";

export const GET = withErrorHandler(async (req: NextRequest) => {
  const log = requestLogger(getCorrelationId(req.headers));
  if (!isAuthorizedCronRequest(req.headers.get("authorization"))) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  try {
    const sent = await processGiftClaimReminders();
    log.info({ sent }, "[cron/gift-reminders] run complete");
    return NextResponse.json<ApiResponse<{ sent: number }>>({
      success: true,
      data: { sent },
    });
  } catch (err) {
    log.error({ err }, "[cron/gift-reminders] run failed");
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Gift reminder job failed" },
      { status: 500 }
    );
  }
});

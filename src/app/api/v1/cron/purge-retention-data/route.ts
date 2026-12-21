import { NextRequest, NextResponse } from "next/server";
import {
  purgeExpiredRetentionData,
  type RetentionPurgeResult,
} from "@/server/services/privacy.service";
import { startTimer, recordCronSuccess, recordCronFailure } from "@/lib/metrics";
import type { ApiResponse } from "@/types";
import { isAuthorizedCronRequest } from "@/server/cron-auth";

/**
 * GET /api/v1/cron/purge-retention-data
 *
 * Issue #693: weekly NDPR retention purge (docs/privacy-data-retention.md §9).
 * Anonymises expired/cancelled gift recipient PII and deletes CSP violation
 * reports and device tracking records past their retention window.
 *
 * Query params:
 *  - `dryRun=true` reports what would be purged without changing anything.
 *
 * Authentication: Bearer token checked against CRON_SECRET env var.
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");

  if (!isAuthorizedCronRequest(authHeader)) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Unauthorized", code: "UNAUTHORIZED" },
      { status: 401 }
    );
  }

  const dryRun = req.nextUrl.searchParams.get("dryRun") === "true";
  const elapsed = startTimer();

  try {
    const result = await purgeExpiredRetentionData({ dryRun });
    const durationMs = elapsed();

    recordCronSuccess("cron/purge-retention-data", durationMs, result.affected);

    return NextResponse.json<ApiResponse<RetentionPurgeResult & { durationMs: number }>>({
      success: true,
      data: { ...result, durationMs },
    });
  } catch (err) {
    const durationMs = elapsed();
    recordCronFailure("cron/purge-retention-data", durationMs, err);
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Retention purge job failed" },
      { status: 500 }
    );
  }
}

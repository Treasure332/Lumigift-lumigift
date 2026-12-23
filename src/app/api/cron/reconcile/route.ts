/**
 * GET /api/cron/reconcile
 *
 * Vercel Cron endpoint for the payment reconciliation job (Issue #703).
 * Scheduled to run every 15 minutes via vercel.json.
 *
 * The job identifies gifts stuck in `pending_payment` for more than 30 minutes
 * (missed or delayed Paystack webhooks), checks Paystack directly for their
 * actual status, then:
 *   - Confirmed paid   → advances gift to `funded`, clears retry counter
 *   - Confirmed failed → cancels gift
 *   - Still pending    → increments retry counter; dead-letters after MAX_RETRIES
 *
 * Authentication: Bearer token checked against CRON_SECRET env var.
 */

import { NextRequest, NextResponse } from "next/server";
import { reconcilePendingPayments } from "@/server/services/payment-reconciliation.service";
import type { ReconcileResult } from "@/server/services/payment-reconciliation.service";
import type { ApiResponse } from "@/types";

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;

  if (!authHeader || !cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Unauthorized", code: "UNAUTHORIZED" },
      { status: 401 }
    );
  }

  const result = await reconcilePendingPayments();

  return NextResponse.json<ApiResponse<ReconcileResult>>({
    success: true,
    data: result,
  });
}

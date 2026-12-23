import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import pool from "@/lib/db";
import { authOptions } from "@/lib/auth";
import { withErrorHandler, withCsrf, rateLimit } from "@/server/middleware";
import { requestUserDataExport, type DataExport } from "@/server/services/privacy.service";
import { sendNotification, NotificationChannel } from "@/server/services/notification.service";
import { buildZip } from "@/lib/zip";
import { getRedisClient } from "@/lib/redis";
import { AppError } from "@/server/errors";
import { serverConfig } from "@/server/config";
import type { ApiResponse } from "@/types";

// Exports are expensive and contain everything we hold — 1 export per user per 24 hours.
const EXPORT_LIMIT = 1;
const EXPORT_WINDOW_MS = 24 * 60 * 60 * 1000;
// Download links expire after 1 hour (Issue #515 — NDPR "secure, time-bound" link).
const DOWNLOAD_TTL_SECONDS = 60 * 60;

type JobStatus = "pending" | "ready" | "expired";

interface ExportJob {
  status: JobStatus;
  zipBase64?: string;
  generatedAt: string;
}

function generateJobId(): string {
  return randomUUID();
}

function jobKey(userId: string, jobId: string): string {
  return `data-export:${userId}:${jobId}`;
}

const exportSchema = z.object({
  confirmOtp: z.string().regex(/^\d{6}$/, "Enter the 6-digit confirmation code"),
});

/**
 * POST /api/v1/users/me/data-export — subject access request.
 *
 * Collects profile, gifts sent/received, transactions, audit logs, and
 * notification preferences, packages them as a JSON file inside a ZIP
 * archive, stores it in Redis (TTL = 1 hour), and emails a secure download
 * link to the user's verified email. The response returns a `jobId` the
 * client polls via GET .../export/status?jobId=… for `pending | ready | expired`.
 *
 * The export is generated synchronously and stored as a ready job. The
 * status endpoint and TTL-based "expired" semantics match the download flow.
 *
 * Rate limited to 1 export per user per 24 hours. Every request is recorded
 * in `data_subject_requests` and requires a fresh, single-use OTP.
 */
export const POST = withErrorHandler(
  withCsrf(async (req: NextRequest) => {
    const session = await getServerSession(authOptions);
    const user = session?.user as { id?: string; phone?: string } | undefined;
    if (!user?.id || !user.phone) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Unauthorized", code: "UNAUTHORIZED" },
        { status: 401 }
      );
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Invalid JSON body", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }
    const parsed = exportSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: parsed.error.issues[0].message, code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    if (!rateLimit(`privacy:export:${user.id}`, EXPORT_LIMIT, EXPORT_WINDOW_MS)) {
      return NextResponse.json<ApiResponse<never>>(
        {
          success: false,
          error: "Export limit reached. Try again tomorrow.",
          code: "RATE_LIMIT_EXCEEDED",
        },
        { status: 429 }
      );
    }

    const { rows: contactRows } = await pool.query<{ email: string | null }>(
      "SELECT email FROM users WHERE id = $1 AND deleted_at IS NULL",
      [user.id]
    );
    const email = contactRows[0]?.email;
    if (!email) {
      return NextResponse.json<ApiResponse<never>>(
        {
          success: false,
          error: "Add an email address to your account before requesting an export.",
          code: "EMAIL_REQUIRED",
        },
        { status: 409 }
      );
    }

    let data: DataExport;
    try {
      data = await requestUserDataExport(
        {
          userId: user.id,
          phone: user.phone,
          ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0].trim(),
          userAgent: req.headers.get("user-agent") ?? undefined,
        },
        parsed.data.confirmOtp
      );
    } catch (err) {
      if (err instanceof AppError) {
        return NextResponse.json<ApiResponse<never>>(
          { success: false, error: err.message, code: err.code },
          { status: err.httpStatus }
        );
      }
      throw err;
    }

    const jsonBuf = Buffer.from(JSON.stringify(data, null, 2), "utf8");
    const zipBuf = buildZip([{ name: "lumigift-data-export.json", content: jsonBuf }]);

    const jobId = generateJobId();
    const redis = await getRedisClient();
    const job: ExportJob = {
      status: "ready",
      zipBase64: zipBuf.toString("base64"),
      generatedAt: data.generatedAt,
    };
    await redis.set(jobKey(user.id, jobId), JSON.stringify(job), { EX: DOWNLOAD_TTL_SECONDS });

    const expiresAt = new Date(Date.now() + DOWNLOAD_TTL_SECONDS * 1000).toISOString();
    const downloadUrl = new URL(
      `/api/v1/users/me/export/download?token=${jobId}`,
      serverConfig.app.url
    ).toString();

    await sendNotification(
      NotificationChannel.Email,
      { type: "data_export_ready", to: email, downloadUrl },
      { dedupKey: `data-export:email:${jobId}` }
    );

    const res = NextResponse.json<
      ApiResponse<{ jobId: string; downloadUrl: string; expiresAt: string }>
    >({
      success: true,
      data: { jobId, downloadUrl, expiresAt },
    });
    res.headers.set("Cache-Control", "no-store");
    return res;
  })
);

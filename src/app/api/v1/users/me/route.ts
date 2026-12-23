/**
 * GET  /api/v1/users/me — returns the current user's profile and notification preferences.
 * PATCH /api/v1/users/me — updates UI preferences (theme) in users.preferences.
 * DELETE /api/v1/users/me — re-authenticated account deletion request: schedules a
 *   30-day grace period instead of deleting immediately (Issue #516).
 *
 * Issue #281: /profile page data source (GET)
 * Issue #516: Account deletion with 30-day grace period (DELETE)
 * Issue #706: Theme preference synced to the user profile (GET + PATCH)
 * Account erasure is immediate after OTP verification; pending gifts are
 * cancelled/refunded before personal data is anonymised.
 */

import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import pool from "@/lib/db";
import { authOptions } from "@/lib/auth";
import { clearSessionCookie } from "@/lib/auth-cookies";
import { withErrorHandler, withCsrf } from "@/server/middleware";
import { getPreferences } from "@/server/services/notification-preferences.service";
import { deleteUserData } from "@/server/services/privacy.service";
import { AppError } from "@/server/errors";
import type { ApiResponse } from "@/types";

// ─── Types ────────────────────────────────────────────────────────────────────

interface UserProfile {
  id: string;
  phone: string;
  displayName: string | null;
  email?: string | null;
  theme: "dark" | "light" | null;
}

interface UserMeResponse {
  user: UserProfile;
  notificationPreferences: Array<{
    channel: "sms" | "email" | "push";
    category: "security" | "lifecycle" | "marketing";
    enabled: boolean;
  }>;
}

// ─── Validation schemas ───────────────────────────────────────────────────────

const deleteSchema = z.object({
  confirmOtp: z.string().regex(/^\d{6}$/, "Enter the 6-digit confirmation code"),
});

const patchSchema = z
  .object({
    theme: z.enum(["dark", "light"]).optional(),
  })
  .strict()
  .refine((v) => v.theme !== undefined, { message: "No updatable preferences provided" });

// ─── GET ──────────────────────────────────────────────────────────────────────

export const GET = withErrorHandler(async (_req: NextRequest) => {
  const session = await getServerSession(authOptions);
  const user = session?.user as { id?: string; phone?: string } | undefined;

  if (!user?.id) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "Unauthorized", code: "UNAUTHORIZED" },
      { status: 401 }
    );
  }

  // Fetch user row
  const userResult = await pool.query<{
    id: string;
    phone: string;
    name: string | null;
    email: string | null;
    theme: string | null;
  }>(
    `SELECT id, phone, name, email, preferences->>'theme' AS theme
       FROM users WHERE id = $1 AND deleted_at IS NULL`,
    [user.id]
  );

  if (userResult.rows.length === 0) {
    return NextResponse.json<ApiResponse<never>>(
      { success: false, error: "User not found", code: "NOT_FOUND" },
      { status: 404 }
    );
  }

  const row = userResult.rows[0];

  // Fetch notification preferences (lazily seeds defaults if missing)
  const prefs = await getPreferences(user.id);

  return NextResponse.json<ApiResponse<UserMeResponse>>({
    success: true,
    data: {
      user: {
        id: row.id,
        phone: row.phone,
        displayName: row.name,
        email: row.email,
        theme: row.theme === "dark" || row.theme === "light" ? row.theme : null,
      },
      notificationPreferences: prefs.preferences,
    },
  });
});

// ─── PATCH ────────────────────────────────────────────────────────────────────

export const PATCH = withErrorHandler(
  withCsrf(async (req: NextRequest) => {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as { id?: string } | undefined;

    if (!sessionUser?.id) {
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

    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: parsed.error.issues[0].message, code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    // jsonb_set merges into the existing JSON so future preference keys are not clobbered.
    const result = await pool.query<{ theme: string }>(
      `UPDATE users
          SET preferences = jsonb_set(preferences, '{theme}', to_jsonb($1::text), true)
        WHERE id = $2 AND deleted_at IS NULL
        RETURNING preferences->>'theme' AS theme`,
      [parsed.data.theme, sessionUser.id]
    );

    if (result.rowCount === 0) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "User not found", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    return NextResponse.json<ApiResponse<{ theme: "dark" | "light" }>>({
      success: true,
      data: { theme: result.rows[0].theme as "dark" | "light" },
    });
  })
);

// ─── DELETE ───────────────────────────────────────────────────────────────────

export const DELETE = withErrorHandler(
  withCsrf(async (req: NextRequest) => {
    const session = await getServerSession(authOptions);
    const sessionUser = session?.user as { id?: string; phone?: string } | undefined;

    if (!sessionUser?.id || !sessionUser.phone) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Unauthorized", code: "UNAUTHORIZED" },
        { status: 401 }
      );
    }

    const userId = sessionUser.id;
    const phone = sessionUser.phone;

    // ── Parse and validate body ──────────────────────────────────────────
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: "Invalid JSON body", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const parsed = deleteSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json<ApiResponse<never>>(
        { success: false, error: parsed.error.issues[0].message, code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const { confirmOtp } = parsed.data;

    try {
      const { cancelledGifts } = await deleteUserData(
        {
          userId,
          phone,
          ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0].trim(),
          userAgent: req.headers.get("user-agent") ?? undefined,
        },
        confirmOtp
      );

      const response = NextResponse.json<ApiResponse<{ deleted: true; cancelledGifts: number }>>({
        success: true,
        data: { deleted: true, cancelledGifts },
      });
      clearSessionCookie(response);
      return response;
    } catch (err) {
      if (err instanceof AppError) {
        return NextResponse.json<ApiResponse<never>>(
          { success: false, error: err.message, code: err.code },
          { status: err.httpStatus }
        );
      }
      throw err;
    }
  })
);

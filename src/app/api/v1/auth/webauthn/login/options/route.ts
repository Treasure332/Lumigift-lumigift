/**
 * POST /api/v1/auth/webauthn/login/options — Begin passkey sign-in
 *
 * Body: `{ phone: string }`. Returns 404 when no passkey is registered so the
 * client can fall back to OTP.
 * Issue #346 — Biometric authentication via WebAuthn.
 */
import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, AppError, ERROR_CODES, validateBody } from "@/server/middleware";
import { webauthnLoginOptionsSchema } from "@/types/schemas";
import pool from "@/lib/db";
import { createAuthenticationOptions } from "@/lib/webauthn";

export const POST = withErrorHandler(async (req: NextRequest) => {
  const parsed = await validateBody(req, webauthnLoginOptionsSchema);
  if (!parsed.success) return parsed.response;
  const { phone } = parsed.data;

  const { rows } = await pool.query<{ id: string }>("SELECT id FROM users WHERE phone = $1", [
    phone,
  ]);
  const options = rows[0] ? await createAuthenticationOptions(rows[0].id) : null;
  if (!options) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "No passkey registered", 404);
  }

  return NextResponse.json({ success: true, data: options });
});

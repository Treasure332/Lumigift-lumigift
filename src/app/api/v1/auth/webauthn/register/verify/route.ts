/**
 * POST /api/v1/auth/webauthn/register/verify — Complete passkey registration
 *
 * Body: the `RegistrationResponseJSON` returned by `startRegistration()`,
 * plus a `phoneOtpToken` proving the user confirmed a phone OTP for this
 * registration ceremony.
 * Issue #346 — Biometric authentication via WebAuthn.
 * Issue #713 — Security hardening: phone OTP confirmation required before the
 * credential is stored, registration challenge consumed exactly once, and
 * generic error messages that never leak internal WebAuthn details.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { withAuth, withErrorHandler, AppError, ERROR_CODES } from "@/server/middleware";
import { verifyRegistration, consumeRegistrationChallenge } from "@/lib/webauthn";
import { verifyPhoneOtpToken } from "@/lib/phone-otp";

/** Generic client-facing message — never expose internal WebAuthn details. */
const GENERIC_REGISTRATION_ERROR = "Passkey registration failed. Please try again.";

export const POST = withErrorHandler(
  withAuth(async (req: NextRequest) => {
    const session = await getServerSession(authOptions);
    const userId = (session!.user as { id: string }).id;

    const body = await req.json().catch(() => null);
    if (
      !body ||
      typeof body !== "object" ||
      typeof body.id !== "string" ||
      typeof body.phoneOtpToken !== "string" ||
      body.phoneOtpToken.length === 0
    ) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, GENERIC_REGISTRATION_ERROR, 400);
    }

    // Registration requires phone OTP confirmation before any credential is stored.
    let otpConfirmed = false;
    try {
      otpConfirmed = await verifyPhoneOtpToken(userId, body.phoneOtpToken);
    } catch {
      otpConfirmed = false;
    }
    if (!otpConfirmed) {
      throw new AppError(
        ERROR_CODES.VERIFICATION_FAILED,
        "Phone verification is required before registering a passkey.",
        403
      );
    }

    // Consume the registration challenge exactly once, before verification, so a
    // replayed or concurrent request can never reuse the same challenge.
    let challengeConsumed = false;
    try {
      challengeConsumed = await consumeRegistrationChallenge(userId, body.id);
    } catch {
      challengeConsumed = false;
    }
    if (!challengeConsumed) {
      throw new AppError(ERROR_CODES.VERIFICATION_FAILED, GENERIC_REGISTRATION_ERROR, 400);
    }

    let verified = false;
    try {
      verified = await verifyRegistration(userId, body);
    } catch {
      // Swallow internal WebAuthn error details; never forward them to the client.
      verified = false;
    }
    if (!verified) {
      throw new AppError(ERROR_CODES.VERIFICATION_FAILED, GENERIC_REGISTRATION_ERROR, 400);
    }

    return NextResponse.json({ success: true, data: { registered: true } });
  })
);
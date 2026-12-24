"use client";

import { useState, useId, useRef, useCallback, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { signIn } from "next-auth/react";
import { invalidatePendingClaims } from "@/hooks/usePendingClaims";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { useCsrf } from "@/hooks/useCsrf";
import styles from "./page.module.css";

type Step = "phone" | "otp" | "totp" | "passkey-offer";

/**
 * Prefix of the error the server returns after a valid SMS OTP when the account
 * has authenticator-app 2FA enabled (issue #635). Mirrors
 * `TWO_FACTOR_REQUIRED_PREFIX` in `@/lib/auth`, which cannot be imported into a
 * client component.
 */
const TWO_FACTOR_REQUIRED_PREFIX = "TWO_FACTOR_REQUIRED:";

/** Maps the stable error messages of the "totp" provider to user-facing copy. */
function twoFactorErrorMessage(code: string | undefined): string {
  if (code === "TWO_FACTOR_LOCKED") {
    return "Too many incorrect codes. Request a new SMS code to start again.";
  }
  if (code === "TWO_FACTOR_EXPIRED") {
    return "This sign-in attempt expired. Go back and request a new SMS code.";
  }
  return "That code is not valid. Check it and try again.";
}

/** Resend cooldown, aligned with the OTP route's per-phone rate limit window. */
const RESEND_COOLDOWN_SECONDS = 60;

/** Failed OTP submissions allowed before the form locks the user out. */
const MAX_ATTEMPTS = 5;

/**
 * Validates that a callbackUrl is safe (same origin, relative path only).
 * Prevents open-redirect attacks via crafted callbackUrl query params.
 */
function sanitizeCallbackUrl(raw: string | null): string {
  const fallback = "/dashboard";
  if (!raw) return fallback;
  // Only allow relative paths starting with a single "/"
  if (!raw.startsWith("/")) return fallback;
  if (raw.startsWith("//")) return fallback;
  if (/^\/[/\\]/.test(raw)) return fallback;
  return raw;
}

export default function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [step, setStep] = useState<Step>("phone");
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  // Issue #635: authenticator-app (TOTP) second step
  const [challenge, setChallenge] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Detected after mount to avoid an SSR/client hydration mismatch
  const [passkeySupported, setPasskeySupported] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPasskeySupported(browserSupportsWebAuthn());
  }, []);

  // ── Resend countdown ────────────────────────────────────────────────────
  const [resendCountdown, setResendCountdown] = useState(0);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const startCountdown = useCallback(() => {
    setResendCountdown(RESEND_COOLDOWN_SECONDS);
    countdownRef.current = setInterval(() => {
      setResendCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(countdownRef.current!);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, []);

  useEffect(() => {
    return () => {
      if (countdownRef.current) clearInterval(countdownRef.current);
    };
  }, []);

  // ── Attempt tracking ────────────────────────────────────────────────────
  const [attemptCount, setAttemptCount] = useState(0);
  const tooManyAttempts = attemptCount >= MAX_ATTEMPTS;

  const { csrfFetch } = useCsrf();
  const errorId = useId();
  const statusId = useId();
  const resendStatusId = useId();

  // Validate the callbackUrl from the query string before use
  const callbackUrl = sanitizeCallbackUrl(searchParams.get("callbackUrl"));

  const handleSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await csrfFetch("/api/v1/auth/send-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      setStep("otp");
      setAttemptCount(0);
      startCountdown();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send OTP");
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendCountdown > 0 || loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await csrfFetch("/api/v1/auth/send-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      setAttemptCount(0);
      startCountdown();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resend OTP");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tooManyAttempts) return;
    setLoading(true);
    setError(null);
    try {
      const result = await signIn("credentials", {
        phone,
        otp,
        redirect: false,
      });
      if (result?.error?.startsWith(TWO_FACTOR_REQUIRED_PREFIX)) {
        // SMS code accepted, but the account also needs its authenticator code.
        setChallenge(result.error.slice(TWO_FACTOR_REQUIRED_PREFIX.length));
        setTotpCode("");
        setStep("totp");
        return;
      }
      if (result?.error) throw new Error("Invalid OTP. Please try again.");
      // Offer passkey registration after a successful OTP login on supported devices
      if (passkeySupported) {
        setStep("passkey-offer");
        return;
      }
      // Redirect to the validated callbackUrl (or /dashboard as fallback)
      void invalidatePendingClaims();
      router.push(callbackUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setLoading(false);
    }
  };

  /** Second step: exchange the challenge + authenticator (or recovery) code for a session. */
  const handleVerifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const result = await signIn("totp", { challenge, code: totpCode.trim(), redirect: false });
      if (result?.error) {
        const message = twoFactorErrorMessage(result.error);
        if (result.error === "TWO_FACTOR_LOCKED" || result.error === "TWO_FACTOR_EXPIRED") {
          setChallenge("");
        }
        throw new Error(message);
      }
      if (passkeySupported) {
        setStep("passkey-offer");
        return;
      }
      void invalidatePendingClaims();
      router.push(callbackUrl);
    } catch (err) {
      setAttemptCount((count) => count + 1);
      setError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setLoading(false);
    }
  };

  /** Sign in with a registered passkey; falls back to OTP when unavailable or it fails. */
  const handlePasskeySignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await csrfFetch("/api/v1/auth/webauthn/login/options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      const json = await res.json();
      if (!json.success) throw new Error("No passkey found for this number. Use a one-time code.");
      const response = await startAuthentication({ optionsJSON: json.data });
      const result = await signIn("webauthn", {
        phone,
        response: JSON.stringify(response),
        redirect: false,
      });
      if (result?.error) throw new Error("Biometric sign-in failed. Use a one-time code instead.");
      void invalidatePendingClaims();
      router.push(callbackUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Biometric sign-in failed");
    } finally {
      setLoading(false);
    }
  };

  /** Register a passkey for the signed-in user, then continue to the app. */
  const handleRegisterPasskey = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await csrfFetch("/api/v1/auth/webauthn/register/options", { method: "POST" });
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      const response = await startRegistration({ optionsJSON: json.data });
      const verifyRes = await csrfFetch("/api/v1/auth/webauthn/register/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(response),
      });
      const verifyJson = await verifyRes.json();
      if (!verifyJson.success) throw new Error(verifyJson.error);
      void invalidatePendingClaims();
      router.push(callbackUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not enable biometric sign-in");
    } finally {
      setLoading(false);
    }
  };

  /** Handle paste events on the OTP input — strip non-digits and trim to 6 chars. */
  const handleOtpPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    setOtp(pasted);
  };

  const stepLabel =
    step === "phone"
      ? "Step 1 of 2: Enter your phone number"
      : step === "otp"
        ? "Step 2 of 2: Enter the verification code"
        : step === "totp"
          ? "Two-factor authentication: enter the code from your authenticator app"
          : "Signed in. Optionally enable biometric sign-in";

  const attemptsRemaining = MAX_ATTEMPTS - attemptCount;

  return (
    <div className={styles.page}>
      <div className={`container container--sm ${styles.inner}`}>
        <div className="card">
          {/* Live region announces step changes to screen readers */}
          <p id={statusId} className="sr-only" aria-live="polite" aria-atomic="true">
            {stepLabel}
          </p>

          <h1 className={styles.title}>
            {step === "phone"
              ? "Sign in to Lumigift"
              : step === "otp"
                ? "Enter your OTP"
                : step === "totp"
                  ? "Two-factor authentication"
                  : "Enable biometric sign-in?"}
          </h1>
          <p className={styles.subtitle} id={`${statusId}-desc`}>
            {step === "phone"
              ? "Enter your phone number to receive a one-time code."
              : step === "otp"
                ? `We sent a 6-digit code to ${phone}.`
                : step === "totp"
                  ? "Enter the 6-digit code from your authenticator app, or one of your recovery codes."
                  : "Use your fingerprint or Face ID next time instead of waiting for a code."}
          </p>

          {step === "passkey-offer" ? (
            <div className={styles.form}>
              {error && (
                <p className={styles.error} role="alert">
                  {error}
                </p>
              )}
              <Button type="button" fullWidth loading={loading} onClick={handleRegisterPasskey}>
                Enable biometric sign-in
              </Button>
              <button
                type="button"
                className="btn btn--ghost btn--sm btn--full"
                onClick={() => router.push(callbackUrl)}
              >
                Not now
              </button>
            </div>
          ) : step === "totp" ? (
            <form
              onSubmit={handleVerifyTotp}
              className={styles.form}
              noValidate
              aria-label="Two-factor authentication form"
              aria-describedby={`${statusId}-desc`}
            >
              <Input
                label="Authenticator or recovery code"
                type="text"
                inputMode="text"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                maxLength={16}
                placeholder="123456"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                required
                aria-label="6-digit authenticator code or a recovery code"
                aria-describedby={error ? errorId : undefined}
                error={error ?? undefined}
              />
              <Button type="submit" fullWidth loading={loading} disabled={!challenge || !totpCode.trim()}>
                Verify &amp; Sign In
              </Button>
              <button
                type="button"
                className="btn btn--ghost btn--sm btn--full"
                onClick={() => {
                  setStep("phone");
                  setChallenge("");
                  setTotpCode("");
                  setError(null);
                }}
              >
                Start over
              </button>
            </form>
          ) : step === "phone" ? (
            <form
              onSubmit={handleSendOtp}
              className={styles.form}
              noValidate
              aria-label="Phone number sign-in form"
              aria-describedby={`${statusId}-desc`}
            >
              <Input
                label="Phone Number"
                type="tel"
                placeholder="+2348012345678"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
                autoComplete="tel"
                aria-label="Phone number in international format, e.g. +2348012345678"
                error={error ?? undefined}
              />
              <Button type="submit" fullWidth loading={loading}>
                Send Code
              </Button>
              {passkeySupported && (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm btn--full"
                  onClick={handlePasskeySignIn}
                  disabled={loading || !phone}
                >
                  Sign in with fingerprint / Face ID
                </button>
              )}
            </form>
          ) : (
            <form
              onSubmit={handleVerifyOtp}
              className={styles.form}
              noValidate
              aria-label="OTP verification form"
              aria-describedby={`${statusId}-desc`}
            >
              <Input
                label="6-Digit Code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="123456"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                onPaste={handleOtpPaste}
                required
                autoComplete="one-time-code"
                aria-label="6-digit one-time password sent to your phone"
                aria-describedby={error ? errorId : undefined}
                error={error ?? undefined}
                disabled={tooManyAttempts}
              />

              {/* Attempt feedback — visible when user has failed at least once */}
              {attemptCount > 0 && !tooManyAttempts && (
                <p className={styles.attemptWarning} role="status" aria-live="polite">
                  {attemptsRemaining === 1
                    ? "1 attempt remaining before you are locked out."
                    : `${attemptsRemaining} attempts remaining.`}
                </p>
              )}

              {/* Lockout message */}
              {tooManyAttempts && (
                <p className={styles.error} role="alert">
                  Too many failed attempts. Please request a new code.
                </p>
              )}

              {/* Standalone error (non-lockout) */}
              {error && !tooManyAttempts && (
                <p id={errorId} className={styles.error} role="alert" aria-live="assertive">
                  {error}
                </p>
              )}

              <Button type="submit" fullWidth loading={loading} disabled={tooManyAttempts}>
                Verify &amp; Sign In
              </Button>

              {/* Resend section */}
              <div className={styles.resendWrapper}>
                {/* Hidden live region announces countdown ticks to screen readers */}
                <span id={resendStatusId} className="sr-only" aria-live="polite" aria-atomic="true">
                  {resendCountdown > 0
                    ? `Resend available in ${resendCountdown} seconds`
                    : "You can now request a new code"}
                </span>

                {resendCountdown > 0 ? (
                  <p className={styles.resendCountdown} aria-hidden="true">
                    Resend code in <span className={styles.resendTimer}>{resendCountdown}s</span>
                  </p>
                ) : (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={handleResendOtp}
                    disabled={loading}
                    aria-describedby={resendStatusId}
                  >
                    Resend code
                  </button>
                )}
              </div>

              <button
                type="button"
                className="btn btn--ghost btn--sm btn--full"
                onClick={() => {
                  setStep("phone");
                  setError(null);
                  setAttemptCount(0);
                  setResendCountdown(0);
                  if (countdownRef.current) clearInterval(countdownRef.current);
                }}
                aria-label="Go back and change your phone number"
              >
                Change number
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

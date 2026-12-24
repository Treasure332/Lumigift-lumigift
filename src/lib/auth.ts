import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { headers } from "next/headers";
import { verifyOtpSchema } from "@/types/schemas";
import { serverConfig } from "@/server/config";
import pool from "@/lib/db";
import { sendNewDeviceAlert } from "@/lib/sms";
import { getCountryFromIp } from "@/lib/device";
import { createHash } from "crypto";
import { normalizePhone } from "@/lib/phone";
import { verifyOtp } from "@/lib/otp";
import { verifyAuthentication } from "@/lib/webauthn";
import {
  completeLoginChallenge,
  createLoginChallenge,
  isTwoFactorEnabled,
} from "@/server/services/two-factor.service";
import { serviceLogger } from "@/lib/logger";
import {
  CALLBACK_COOKIE_NAME,
  CSRF_COOKIE_OPTIONS,
  NEXTAUTH_CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_OPTIONS,
} from "@/lib/auth-cookies";
import {
  jwtRotationOptions,
  isRefreshTokenRevoked,
  revokeRefreshToken,
  issueRefreshToken,
} from "@/lib/jwt-rotation";

const log = serviceLogger("auth");

function fingerprintFromHeaders(ua: string, lang: string, enc: string): string {
  return createHash("sha256").update(`${ua}|${lang}|${enc}`).digest("hex");
}

async function handleDeviceCheck(
  userId: string,
  phone: string,
  fingerprint: string,
  ip: string
): Promise<void> {
  const { rows } = await pool.query(
    "SELECT 1 FROM known_devices WHERE user_id = $1 AND fingerprint = $2",
    [userId, fingerprint]
  );

  if (rows.length === 0) {
    // New device — register it and send alert
    await pool.query(
      `INSERT INTO known_devices (user_id, fingerprint)
       VALUES ($1, $2)
       ON CONFLICT (user_id, fingerprint) DO UPDATE SET last_seen_at = NOW()`,
      [userId, fingerprint]
    );

    const [country] = await Promise.all([getCountryFromIp(ip)]);
    const time = new Date().toUTCString();
    const reportUrl = `${serverConfig.app.url}/api/v1/auth/report-login?uid=${encodeURIComponent(userId)}&fp=${encodeURIComponent(fingerprint)}`;

    // Fire-and-forget — don't block login on SMS failure
    sendNewDeviceAlert(phone, { time, country, reportUrl }).catch((err) =>
      log.error({ err }, "sendNewDeviceAlert failed")
    );
  } else {
    // Known device — refresh last_seen_at
    await pool.query(
      "UPDATE known_devices SET last_seen_at = NOW() WHERE user_id = $1 AND fingerprint = $2",
      [userId, fingerprint]
    );
  }
}

/** Prefix of the error thrown after the SMS OTP when a TOTP code is still required (issue #635). */
export const TWO_FACTOR_REQUIRED_PREFIX = "TWO_FACTOR_REQUIRED:";

type AuthUser = { id: string; phone: string; name: string };

/** Runs the new-device check for a fully authenticated user; never blocks sign-in. */
async function runDeviceCheck(user: AuthUser): Promise<void> {
  try {
    const reqHeaders = await headers();
    const ua = reqHeaders.get("user-agent") ?? "";
    const lang = reqHeaders.get("accept-language") ?? "";
    const enc = reqHeaders.get("accept-encoding") ?? "";
    const ip = reqHeaders.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
    const fingerprint = fingerprintFromHeaders(ua, lang, enc);

    await handleDeviceCheck(user.id, user.phone, fingerprint, ip);
  } catch (err) {
    // Never block login due to device-check errors
    log.error({ err }, "device check error");
  }
}

const isProd = process.env.NODE_ENV === "production";

// Cookie security flags — enforced in production, relaxed locally so HTTP dev
// server works without HTTPS.
const secureCookieOptions = {
  httpOnly: true,
  sameSite: "strict" as const,
  secure: isProd,
  path: "/",
};

/** NextAuth configuration: JWT sessions with rotating refresh tokens and strict, HTTP-only cookies. */
export const authOptions: NextAuthOptions = {
  session: { strategy: "jwt" },
  jwt: jwtRotationOptions,
  pages: {
    signIn: "/auth/login",
    error: "/auth/error",
  },
  cookies: {
    sessionToken: {
      name: SESSION_COOKIE_NAME,
      options: SESSION_COOKIE_OPTIONS,
    },
    callbackUrl: {
      name: CALLBACK_COOKIE_NAME,
      options: SESSION_COOKIE_OPTIONS,
    },
    csrfToken: {
      name: NEXTAUTH_CSRF_COOKIE_NAME,
      options: CSRF_COOKIE_OPTIONS,
    },
  },
  providers: [
    CredentialsProvider({
      name: "Phone OTP",
      credentials: {
        phone: { label: "Phone", type: "text" },
        otp: { label: "OTP", type: "text" },
      },
      async authorize(credentials) {
        const parsed = verifyOtpSchema.safeParse(credentials);
        if (!parsed.success) return null;

        // parsed.data.phone is already E.164 (normalized by the Zod schema)
        const phone = normalizePhone(parsed.data.phone);
        if (!phone) return null;

        const result = await verifyOtp(phone, parsed.data.otp);
        if (!result.success) {
          // Throw so NextAuth surfaces the message; locked === true means HTTP 429 semantics.
          throw new Error(result.message);
        }

        const { rows } = await pool.query<{
          id: string;
          phone: string;
          name: string;
          is_banned: boolean;
        }>("SELECT id, phone, name, is_banned FROM users WHERE phone = $1", [phone]);
        if (rows.length === 0 || rows[0].is_banned) return null;
        const user = rows[0];

        // Issue #635 — accounts with TOTP enabled need a second factor before a
        // session is issued. The SMS OTP is already consumed, so hand back a
        // short-lived challenge token the client exchanges (with the TOTP or a
        // recovery code) via the "totp" provider below.
        if (await isTwoFactorEnabled(user.id)) {
          const challenge = await createLoginChallenge(user.id);
          throw new Error(`${TWO_FACTOR_REQUIRED_PREFIX}${challenge}`);
        }

        await runDeviceCheck(user);

        return user;
      },
    }),
    // Issue #635 — second step of login for accounts with TOTP 2FA enabled.
    CredentialsProvider({
      id: "totp",
      name: "Authenticator code",
      credentials: {
        challenge: { label: "Challenge", type: "text" },
        code: { label: "Code", type: "text" },
      },
      async authorize(credentials) {
        if (!credentials?.challenge || !credentials?.code) return null;

        const result = await completeLoginChallenge(credentials.challenge, credentials.code);
        if (!result.ok) {
          // Stable, non-revealing messages the login page maps to copy.
          if (result.reason === "locked") throw new Error("TWO_FACTOR_LOCKED");
          if (result.reason === "invalid_challenge") throw new Error("TWO_FACTOR_EXPIRED");
          throw new Error("TWO_FACTOR_INVALID");
        }

        const { rows } = await pool.query<AuthUser>(
          "SELECT id, phone, name FROM users WHERE id = $1",
          [result.userId]
        );
        const user = rows[0];
        if (!user) return null;

        await runDeviceCheck(user);
        return user;
      },
    }),
    // Issue #346 — passkey (WebAuthn) sign-in as an alternative to OTP.
    CredentialsProvider({
      id: "webauthn",
      name: "Passkey",
      credentials: {
        phone: { label: "Phone", type: "text" },
        response: { label: "WebAuthn response", type: "text" },
      },
      async authorize(credentials) {
        const phone = credentials?.phone ? normalizePhone(credentials.phone) : null;
        if (!phone || !credentials?.response) return null;

        const { rows } = await pool.query<{
          id: string;
          phone: string;
          name: string;
          is_banned: boolean;
        }>("SELECT id, phone, name, is_banned FROM users WHERE phone = $1", [phone]);
        const user = rows[0];
        if (!user || user.is_banned) return null;

        try {
          const verified = await verifyAuthentication(user.id, JSON.parse(credentials.response));
          return verified ? user : null;
        } catch (err) {
          log.warn({ err }, "webauthn verification error");
          return null;
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        // Initial sign-in — establish identity and issue the first refresh token.
        token.id = user.id;
        token.phone = (user as { phone?: string }).phone;
        token.refreshJti = await issueRefreshToken(token.id as string);
        return token;
      }

      const { rows } = await pool.query<{ is_banned: boolean }>(
        "SELECT is_banned FROM users WHERE id = $1",
        [token.id]
      );
      if (rows.length === 0 || rows[0].is_banned) return null;

      // Subsequent calls are access-token refreshes. Rotate the refresh token:
      // reject reuse of a denylisted jti, otherwise denylist the old jti for its
      // remaining TTL and issue a fresh one.
      const oldJti = token.refreshJti as string | undefined;
      if (oldJti) {
        if (await isRefreshTokenRevoked(oldJti)) {
          // Reused / revoked refresh token — invalidate the session (401).
          throw new Error("Refresh token has been revoked");
        }
        await revokeRefreshToken(oldJti);
      }
      token.refreshJti = await issueRefreshToken(token.id as string);
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        (session.user as { id?: string }).id = token.id as string;
        (session.user as { phone?: string }).phone = token.phone as string;
      }
      return session;
    },
  },
};

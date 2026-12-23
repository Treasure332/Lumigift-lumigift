/**
 * WebAuthn (passkey) helpers — issue #346
 *
 * Registration happens after a successful OTP login; subsequent logins can use
 * the platform authenticator (fingerprint / Face ID) instead of OTP. Challenges
 * are single-use and stored in Redis with a short TTL.
 */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import pool from "@/lib/db";
import { withRedis } from "@/lib/redis";
import { serverConfig } from "@/server/config";

const CHALLENGE_TTL_SECONDS = 300;

/** RP ID is pinned to the production domain and never derived from request data. */
const PINNED_RP_ID = "lumigift.com";

const appUrl = new URL(serverConfig.app.url);
const rpID = PINNED_RP_ID;
const expectedOrigin = appUrl.origin;

/** Generic error surfaced to clients; internal WebAuthn details are never leaked. */
export class WebAuthnError extends Error {
  constructor() {
    super("Authentication failed");
    this.name = "WebAuthnError";
  }
}

function assertRpId(actual: string | undefined): void {
  if (actual !== PINNED_RP_ID) {
    throw new WebAuthnError();
  }
}

interface StoredCredential {
  id: string;
  public_key: Buffer;
  counter: string;
  transports: string[];
}

function challengeKey(purpose: "register" | "login", userId: string): string {
  return `webauthn:challenge:${purpose}:${userId}`;
}

async function storeChallenge(key: string, challenge: string): Promise<void> {
  await withRedis("webauthn:challenge:set", (r) =>
    r.set(key, challenge, { EX: CHALLENGE_TTL_SECONDS })
  );
}

/** Reads and deletes a challenge so it can only be used once. */
async function consumeChallenge(key: string): Promise<string | null> {
  return withRedis("webauthn:challenge:consume", async (r) => {
    const challenge = await r.get(key);
    if (challenge) await r.del(key);
    return challenge;
  });
}

/**
 * Marks an authentication challenge as consumed in the database. Returns false
 * when the challenge was already consumed (replay attempt).
 */
async function markChallengeConsumed(userId: string, challenge: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `INSERT INTO webauthn_consumed_challenges (user_id, challenge, consumed_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (user_id, challenge) DO NOTHING`,
    [userId, challenge]
  );
  return rowCount === 1;
}

/** Returns true when the user has a verified phone OTP confirmation on record. */
async function hasVerifiedPhoneOtp(userId: string): Promise<boolean> {
  const { rows } = await pool.query<{ verified: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM phone_otp_verifications
       WHERE user_id = $1 AND verified_at IS NOT NULL
     ) AS verified`,
    [userId]
  );
  return rows[0]?.verified === true;
}

async function getCredentials(userId: string): Promise<StoredCredential[]> {
  const { rows } = await pool.query<StoredCredential>(
    "SELECT id, public_key, counter, transports FROM webauthn_credentials WHERE user_id = $1",
    [userId]
  );
  return rows;
}

/** Builds WebAuthn registration options for a user, excluding their existing passkeys, and stores the challenge. */
export async function createRegistrationOptions(userId: string, phone: string) {
  const existing = await getCredentials(userId);
  const options = await generateRegistrationOptions({
    rpName: serverConfig.app.name,
    rpID,
    userName: phone,
    userID: new TextEncoder().encode(userId),
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({
      id: c.id,
      transports: c.transports as AuthenticatorTransportFuture[],
    })),
    authenticatorSelection: {
      authenticatorAttachment: "platform",
      residentKey: "preferred",
      userVerification: "required",
    },
  });
  await storeChallenge(challengeKey("register", userId), options.challenge);
  return options;
}

/** Verifies a passkey registration response against the stored challenge and persists the credential. Returns `false` on any failure. */
export async function verifyRegistration(
  userId: string,
  response: RegistrationResponseJSON
): Promise<boolean> {
  try {
    // Registration requires a confirmed phone OTP before a credential is stored.
    if (!(await hasVerifiedPhoneOtp(userId))) return false;

    const expectedChallenge = await consumeChallenge(challengeKey("register", userId));
    if (!expectedChallenge) return false;

    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
    if (!verified || !registrationInfo) return false;

    assertRpId(registrationInfo.rpID);

    const { credential } = registrationInfo;
    await pool.query(
      "INSERT INTO webauthn_credentials (id, user_id, public_key, counter, transports) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING",
      [
        credential.id,
        userId,
        Buffer.from(credential.publicKey),
        credential.counter,
        credential.transports ?? [],
      ]
    );
    return true;
  } catch {
    // Never leak internal WebAuthn verification details to the client.
    return false;
  }
}

/** Returns authentication options, or `null` when the user has no registered passkey. */
export async function createAuthenticationOptions(userId: string) {
  const credentials = await getCredentials(userId);
  if (credentials.length === 0) return null;

  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: "required",
    allowCredentials: credentials.map((c) => ({
      id: c.id,
      transports: c.transports as AuthenticatorTransportFuture[],
    })),
  });
  await storeChallenge(challengeKey("login", userId), options.challenge);
  return options;
}

/** Verifies a passkey login response against the stored challenge and credential, then updates the signature counter. Returns `false` on any failure. */
export async function verifyAuthentication(
  userId: string,
  response: AuthenticationResponseJSON
): Promise<boolean> {
  try {
    const expectedChallenge = await consumeChallenge(challengeKey("login", userId));
    if (!expectedChallenge) return false;

    // Reject replayed challenges that were already consumed.
    if (!(await markChallengeConsumed(userId, expectedChallenge))) return false;

    const stored = (await getCredentials(userId)).find((c) => c.id === response.id);
    if (!stored) return false;

    const storedCounter = Number(stored.counter);

    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: stored.id,
        publicKey: new Uint8Array(stored.public_key),
        counter: storedCounter,
        transports: stored.transports as AuthenticatorTransportFuture[],
      },
    });
    if (!verified) return false;

    assertRpId(authenticationInfo.rpID);

    // Counter must strictly increase to detect cloned authenticators.
    const newCounter = Number(authenticationInfo.newCounter);
    if (!Number.isFinite(newCounter) || newCounter <= storedCounter) {
      return false;
    }

    await pool.query(
      "UPDATE webauthn_credentials SET counter = $1, last_used_at = NOW() WHERE id = $2",
      [newCounter, stored.id]
    );
    return true;
  } catch {
    // Never leak internal WebAuthn verification details to the client.
    return false;
  }
}

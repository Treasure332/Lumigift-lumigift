import { randomUUID, timingSafeEqual, createHmac } from "crypto";
import pool from "@/lib/db";
import { serverConfig } from "@/server/config";

/**
 * Invitation lifecycle for gifts sent to recipients without a Lumigift
 * account (issue #723).
 *
 * The claim link handed to the recipient carries a signed JWT (HS256, keyed by
 * the NextAuth secret) whose payload contains only the gift ID and the
 * recipient phone hash — never the plaintext phone number. The opaque random
 * token column of the previous implementation is replaced by that JWT, so the
 * database row and the link can never drift apart.
 *
 * Lifecycle rules enforced here:
 *  - An invitation expires 7 days after creation (JWT `exp` mirrors the row's
 *    `expires_at`).
 *  - An invitation can only be claimed once: `claimInvitation` only updates
 *    rows that are still `pending`/`accepted`, so a second claim attempt on the
 *    same invitation fails.
 *  - Row lookups always re-check the stored phone hash against the JWT claim,
 *    so a token minted for one gift cannot be replayed against another.
 */

/** How long an invitation stays claimable. */
export const INVITATION_TTL_DAYS = 7;

/** JWT signing key derived from the NextAuth secret (>= 32 bytes). */
function invitationSecret(): string {
  return serverConfig.auth.secret;
}

/** Constant-time string equality guard. */
function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Minimal HS256 JWT primitives (standard compact serialization). */

interface InvitationClaims {
  giftId: string;
  ph: string;
  jti: string;
  iat: number;
  exp: number;
}

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function signHs256(signingInput: string, secret: string): string {
  return createHmac("sha256", secret).update(signingInput).digest("base64url");
}

/** Signs the invitation claims as a compact HS256 JWT. */
function signInvitationJwt(claims: InvitationClaims): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify(claims));
  const signingInput = `${header}.${payload}`;
  return `${signingInput}.${signHs256(signingInput, invitationSecret())}`;
}

/**
 * Verifies a compact HS256 JWT: signature must match the server secret and
 * `exp` must still be in the future. Returns the decoded claims, or null for
 * any malformed, forged or expired token.
 */
function verifyInvitationJwt(token: string): InvitationClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const signingInput = `${parts[0]}.${parts[1]}`;
  if (!safeEqual(signHs256(signingInput, invitationSecret()), parts[2])) return null;

  try {
    const claims = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    ) as InvitationClaims;
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) return null;
    if (typeof claims.giftId !== "string" || typeof claims.ph !== "string") return null;
    if (typeof claims.jti !== "string") return null;
    return claims;
  } catch {
    return null;
  }
}

/** Details describing a validated, still-claimable invitation. */
export interface ValidatedInvitation {
  id: string;
  giftId: string;
  recipientPhoneHash: string;
  recipientPhone: string;
  expiresAt: Date;
}

/**
 * Creates a one-time invitation for an unregistered gift recipient.
 *
 * The returned string is a signed JWT (HS256) with claims:
 *  - `giftId` — the gift the invitation unlocks
 *  - `ph`     — SHA-256 hash of the recipient's E.164 phone number
 *  - `jti`    — the invitation row ID, used for single-claim enforcement
 *
 * @param giftId - The UUID of the gift.
 * @param recipientPhoneHash - SHA-256 hex digest of the recipient's phone number.
 * @param recipientPhone - E.164 recipient phone (kept only until the invitation
 *   is claimed or expires, so the OTP SMS can be addressed without a user row).
 * @returns The signed invitation JWT to embed in the claim link.
 */
export async function createGiftInvitation(
  giftId: string,
  recipientPhoneHash: string,
  recipientPhone: string
): Promise<string> {
  const invitationId = randomUUID();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);

  const token = signInvitationJwt({
    giftId,
    ph: recipientPhoneHash,
    jti: invitationId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(expiresAt.getTime() / 1000),
  });

  await pool.query(
    `INSERT INTO gift_invitations (id, gift_id, recipient_phone_hash, recipient_phone, token, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [invitationId, giftId, recipientPhoneHash, recipientPhone, token, expiresAt]
  );

  return token;
}

/**
 * Validates an invitation claim-link token.
 *
 * Validation performed, in order:
 *  1. JWT signature and expiry (HS256, 7-day `exp`) are verified.
 *  2. The invitation row referenced by the JWT `jti` must exist, still be
 *     `pending`, and not have passed its stored `expires_at`.
 *  3. The stored token, gift ID and phone hash must match the JWT claims.
 *
 * @param token - The invitation JWT from the claim link.
 * @returns The invitation details if valid, or null if invalid/expired/claimed.
 */
export async function validateInvitationToken(token: string): Promise<ValidatedInvitation | null> {
  let claims: ReturnType<typeof verifyInvitationJwt>;
  try {
    claims = verifyInvitationJwt(token);
  } catch {
    return null;
  }
  if (!claims) return null;

  const invitationId = claims.jti;
  const giftId = claims.giftId;
  const phoneHash = claims.ph;

  const { rows } = await pool.query<{
    id: string;
    gift_id: string;
    recipient_phone_hash: string;
    recipient_phone: string;
    token: string;
    expires_at: Date;
  }>(
    `SELECT id, gift_id, recipient_phone_hash, recipient_phone, token, expires_at
     FROM gift_invitations
     WHERE id = $1 AND status = 'pending' AND expires_at > NOW()`,
    [invitationId]
  );

  if (rows.length === 0) return null;

  const row = rows[0];
  if (!safeEqual(row.token, token)) return null;
  if (row.gift_id !== giftId || row.recipient_phone_hash !== phoneHash) return null;

  return {
    id: row.id,
    giftId: row.gift_id,
    recipientPhoneHash: row.recipient_phone_hash,
    recipientPhone: row.recipient_phone,
    expiresAt: new Date(row.expires_at),
  };
}

/**
 * Marks an invitation as accepted (after the recipient registers).
 * Only transitions rows that are still `pending`.
 *
 * @param invitationId - The invitation record ID.
 * @returns True if updated successfully, false if not found or not pending.
 */
export async function acceptInvitation(invitationId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE gift_invitations SET status = 'accepted', updated_at = NOW()
     WHERE id = $1 AND status = 'pending'`,
    [invitationId]
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Marks an invitation as claimed after the gift has been successfully claimed.
 * The `status IN ('pending', 'accepted')` guard makes the transition single-use:
 * a second claim attempt with the same invitation finds no updatable row and
 * returns false.
 *
 * @param invitationId - The invitation record ID.
 * @returns True if this call consumed the invitation, false if it was already
 *   claimed or expired.
 */
export async function claimInvitation(invitationId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE gift_invitations SET status = 'claimed', updated_at = NOW()
     WHERE id = $1 AND status IN ('pending', 'accepted')`,
    [invitationId]
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Rolls an invitation back to `pending` after a claim attempt failed after the
 * invitation had already been consumed. Keeps the "one claim" guarantee from
 * permanently locking a recipient out when the payout itself errors.
 *
 * @param invitationId - The invitation record ID.
 */
export async function resetInvitationToPending(invitationId: string): Promise<void> {
  await pool.query(
    `UPDATE gift_invitations SET status = 'pending', updated_at = NOW()
     WHERE id = $1 AND status = 'claimed'`,
    [invitationId]
  );
}

/**
 * Retrieves invitation details by phone and gift ID (used by the authenticated
 * claim route to associate a claim with an existing account).
 *
 * @param recipientPhone - The E.164-formatted phone number.
 * @param giftId - The gift UUID.
 * @returns The invitation details if found and still claimable, otherwise null.
 */
export async function getInvitationByPhoneAndGift(
  recipientPhone: string,
  giftId: string
): Promise<{
  id: string;
  status: string;
} | null> {
  const { rows } = await pool.query<{ id: string; status: string }>(
    `SELECT id, status FROM gift_invitations
     WHERE recipient_phone = $1 AND gift_id = $2
       AND status IN ('pending', 'accepted')
       AND expires_at > NOW()`,
    [recipientPhone, giftId]
  );

  if (rows.length === 0) return null;
  return {
    id: rows[0].id,
    status: rows[0].status,
  };
}

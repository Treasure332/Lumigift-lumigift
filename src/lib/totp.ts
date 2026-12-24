/**
 * TOTP (RFC 6238) primitives for two-factor authentication (issue #635).
 *
 * Pure crypto helpers with no I/O:
 *  - RFC 4648 base32 and RFC 4226/6238 code generation (HMAC-SHA1, 6 digits,
 *    30 s step — the parameters every authenticator app supports),
 *  - replay-safe verification with a ±1 step clock-skew window,
 *  - AES-256-GCM encryption of the shared secret at rest (key from
 *    `TOTP_ENCRYPTION_KEY`, ciphertext bound to the owning user),
 *  - single-use recovery codes, stored only as keyed HMAC-SHA256 hashes.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "crypto";

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Number of steps either side of "now" that are accepted (clock skew). */
export const TOTP_WINDOW = 1;
export const RECOVERY_CODE_COUNT = 10;

// ── base32 (RFC 4648, no padding) ───────────────────────────────────────────────

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error("Invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// ── HOTP / TOTP ─────────────────────────────────────────────────────────────────

/** A fresh 160-bit shared secret, base32 encoded (what authenticator apps expect). */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function hotp(secretBase32: string, counter: number, digits = TOTP_DIGITS): string {
  const key = base32Decode(secretBase32);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", key).update(message).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return (binary % 10 ** digits).toString().padStart(digits, "0");
}

export function totpStep(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
}

/** The code an authenticator app would display at `nowMs`. */
export function generateTotp(secretBase32: string, nowMs: number = Date.now()): string {
  return hotp(secretBase32, totpStep(nowMs));
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Verifies a 6-digit code within ±{@link TOTP_WINDOW} steps of `nowMs`.
 *
 * @param lastUsedStep - Highest step already accepted for this secret; any code
 *   for a step at or below it is rejected so a code can never be replayed.
 * @returns The matched step (persist it as the new `lastUsedStep`) or `null`.
 */
export function verifyTotp(
  secretBase32: string,
  token: string,
  options: { nowMs?: number; lastUsedStep?: number | null } = {}
): number | null {
  if (!/^\d{6}$/.test(token)) return null;
  const current = totpStep(options.nowMs ?? Date.now());
  let matched: number | null = null;
  // Always evaluate every candidate so timing does not reveal which step matched.
  for (let delta = -TOTP_WINDOW; delta <= TOTP_WINDOW; delta++) {
    const step = current + delta;
    if (step < 0) continue;
    if (safeEqual(hotp(secretBase32, step), token) && matched === null) matched = step;
  }
  if (matched === null) return null;
  if (options.lastUsedStep != null && matched <= options.lastUsedStep) return null;
  return matched;
}

/** `otpauth://` provisioning URI consumed by authenticator apps / QR scanners. */
export function buildOtpauthUri(params: {
  secret: string;
  accountName: string;
  issuer: string;
}): string {
  const label = `${encodeURIComponent(params.issuer)}:${encodeURIComponent(params.accountName)}`;
  const query = new URLSearchParams({
    secret: params.secret,
    issuer: params.issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

// ── Encryption at rest (AES-256-GCM) ────────────────────────────────────────────

export class TotpKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TotpKeyError";
  }
}

/**
 * Reads `TOTP_ENCRYPTION_KEY`: a 32-byte key as 64 hex characters or base64.
 * Generate one with `openssl rand -hex 32`. Throws {@link TotpKeyError} (never
 * echoing the value) when it is missing or malformed.
 */
export function getTotpKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const raw = env.TOTP_ENCRYPTION_KEY?.trim();
  if (!raw) throw new TotpKeyError("TOTP_ENCRYPTION_KEY is not configured");
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, "hex");
  else if (/^[A-Za-z0-9+/]{43}=?$/.test(raw)) key = Buffer.from(raw, "base64");
  if (!key || key.length !== 32) {
    throw new TotpKeyError("TOTP_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)");
  }
  return key;
}

const ENCRYPTION_VERSION = "v1";

/**
 * Encrypts a TOTP secret. The user id is authenticated as additional data, so a
 * ciphertext copied onto another user's row will not decrypt.
 * Format: `v1.<iv>.<tag>.<ciphertext>` (base64url).
 */
export function encryptTotpSecret(secret: string, userId: string, key: Buffer = getTotpKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`totp:${userId}`));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [ENCRYPTION_VERSION, iv, tag, ciphertext].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

export function decryptTotpSecret(stored: string, userId: string, key: Buffer = getTotpKey()): string {
  const [version, iv, tag, ciphertext] = stored.split(".");
  if (version !== ENCRYPTION_VERSION || !iv || !tag || !ciphertext) {
    throw new Error("Unsupported TOTP secret format");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(`totp:${userId}`));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

// ── Recovery codes ──────────────────────────────────────────────────────────────

/** No 0/O/1/I so codes survive being read aloud or hand-copied. */
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const RECOVERY_LENGTH = 10;

/** Canonical form: upper-case, no separators. Returns null if the shape is wrong. */
export function normalizeRecoveryCode(input: string): string | null {
  const clean = input.replace(/[\s-]/g, "").toUpperCase();
  if (clean.length !== RECOVERY_LENGTH) return null;
  for (const ch of clean) if (!RECOVERY_ALPHABET.includes(ch)) return null;
  return clean;
}

/** 10 random codes formatted `XXXXX-XXXXX` (~50 bits of entropy each). */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: count }, () => {
    let code = "";
    for (let i = 0; i < RECOVERY_LENGTH; i++) code += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
    return `${code.slice(0, 5)}-${code.slice(5)}`;
  });
}

/**
 * Keyed hash (HMAC-SHA256) of a recovery code. Codes are high-entropy random
 * values, so a keyed fast hash is appropriate; the key is derived from the
 * encryption key, so a database leak alone cannot be used to test guesses.
 * Returns null when `code` is not shaped like a recovery code.
 */
export function hashRecoveryCode(code: string, key: Buffer = getTotpKey()): string | null {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized) return null;
  const pepper = createHmac("sha256", key).update("lumigift:recovery-code:v1").digest();
  return createHmac("sha256", pepper).update(normalized).digest("hex");
}

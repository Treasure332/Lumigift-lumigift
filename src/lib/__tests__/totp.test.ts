/**
 * @jest-environment node
 */
import { randomBytes } from "crypto";
import {
  RECOVERY_CODE_COUNT,
  TotpKeyError,
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotp,
  generateTotpSecret,
  getTotpKey,
  hashRecoveryCode,
  hotp,
  normalizeRecoveryCode,
  verifyTotp,
} from "@/lib/totp";

// RFC 6238 appendix B secret ("12345678901234567890") in base32.
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const KEY = randomBytes(32);

describe("base32", () => {
  it("round-trips arbitrary bytes", () => {
    const bytes = randomBytes(20);
    expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
  });

  it("encodes the RFC secret", () => {
    expect(base32Encode(Buffer.from("12345678901234567890"))).toBe(RFC_SECRET);
  });

  it("tolerates lower-case, spaces and padding", () => {
    expect(base32Decode("gezd gnbv gy3t qojq====").toString()).toBe("123456789012");
  });

  it("rejects characters outside the alphabet", () => {
    expect(() => base32Decode("not*base32")).toThrow();
  });
});

describe("generateTotpSecret", () => {
  it("returns a 160-bit base32 secret that is unique per call", () => {
    const a = generateTotpSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(generateTotpSecret()).not.toBe(a);
  });
});

describe("RFC 6238 vectors (SHA-1, last 6 of the 8-digit values)", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("T=%i → %s", (seconds, expected) => {
    expect(generateTotp(RFC_SECRET, seconds * 1000)).toBe(expected);
  });

  it("matches RFC 4226 HOTP counter 0", () => {
    expect(hotp(RFC_SECRET, 0)).toBe("755224");
  });
});

describe("verifyTotp", () => {
  const now = 1_700_000_000_000;
  const step = Math.floor(now / 1000 / 30);

  it("accepts the current code and returns its step", () => {
    expect(verifyTotp(RFC_SECRET, generateTotp(RFC_SECRET, now), { nowMs: now })).toBe(step);
  });

  it("accepts ±1 step of clock drift but not more", () => {
    expect(verifyTotp(RFC_SECRET, generateTotp(RFC_SECRET, now - 30_000), { nowMs: now })).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, generateTotp(RFC_SECRET, now + 30_000), { nowMs: now })).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, generateTotp(RFC_SECRET, now - 90_000), { nowMs: now })).toBeNull();
  });

  it("rejects a step that was already used (replay)", () => {
    const code = generateTotp(RFC_SECRET, now);
    expect(verifyTotp(RFC_SECRET, code, { nowMs: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(RFC_SECRET, code, { nowMs: now, lastUsedStep: step - 1 })).toBe(step);
  });

  it("rejects malformed tokens", () => {
    for (const bad of ["", "12345", "1234567", "abcdef", "12 456"]) {
      expect(verifyTotp(RFC_SECRET, bad, { nowMs: now })).toBeNull();
    }
  });
});

describe("buildOtpauthUri", () => {
  it("builds a scannable provisioning URI", () => {
    const uri = buildOtpauthUri({ secret: RFC_SECRET, accountName: "+2348012345678", issuer: "Lumigift" });
    expect(uri.startsWith("otpauth://totp/Lumigift:")).toBe(true);
    const q = new URL(uri).searchParams;
    expect(q.get("secret")).toBe(RFC_SECRET);
    expect(q.get("issuer")).toBe("Lumigift");
    expect(q.get("digits")).toBe("6");
    expect(q.get("period")).toBe("30");
  });
});

describe("getTotpKey", () => {
  it("accepts 64 hex chars and 32-byte base64", () => {
    expect(getTotpKey({ TOTP_ENCRYPTION_KEY: KEY.toString("hex") } as never).equals(KEY)).toBe(true);
    expect(getTotpKey({ TOTP_ENCRYPTION_KEY: KEY.toString("base64") } as never).equals(KEY)).toBe(true);
  });

  it("fails closed when missing or malformed, without echoing the value", () => {
    expect(() => getTotpKey({} as never)).toThrow(TotpKeyError);
    const bad = "super-secret-but-short";
    try {
      getTotpKey({ TOTP_ENCRYPTION_KEY: bad } as never);
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(TotpKeyError);
      expect((err as Error).message).not.toContain(bad);
    }
  });
});

describe("secret encryption", () => {
  it("round-trips and does not contain the plaintext", () => {
    const stored = encryptTotpSecret(RFC_SECRET, "user-1", KEY);
    expect(stored.startsWith("v1.")).toBe(true);
    expect(stored).not.toContain(RFC_SECRET);
    expect(decryptTotpSecret(stored, "user-1", KEY)).toBe(RFC_SECRET);
  });

  it("uses a fresh IV each time", () => {
    expect(encryptTotpSecret(RFC_SECRET, "u", KEY)).not.toBe(encryptTotpSecret(RFC_SECRET, "u", KEY));
  });

  it("is bound to the user id", () => {
    const stored = encryptTotpSecret(RFC_SECRET, "user-1", KEY);
    expect(() => decryptTotpSecret(stored, "user-2", KEY)).toThrow();
  });

  it("detects tampering and a wrong key", () => {
    const stored = encryptTotpSecret(RFC_SECRET, "user-1", KEY);
    const parts = stored.split(".");
    const flipped = Buffer.from(parts[3], "base64url");
    flipped[0] ^= 0xff;
    parts[3] = flipped.toString("base64url");
    expect(() => decryptTotpSecret(parts.join("."), "user-1", KEY)).toThrow();
    expect(() => decryptTotpSecret(stored, "user-1", randomBytes(32))).toThrow();
  });

  it("rejects unknown formats", () => {
    expect(() => decryptTotpSecret("v9.a.b.c", "u", KEY)).toThrow(/format/);
    expect(() => decryptTotpSecret("garbage", "u", KEY)).toThrow();
  });
});

describe("recovery codes", () => {
  it("generates 10 distinct XXXXX-XXXXX codes", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const c of codes) expect(c).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  });

  it("normalizes case, spaces and dashes", () => {
    expect(normalizeRecoveryCode("abcde-fghjk")).toBe("ABCDEFGHJK");
    expect(normalizeRecoveryCode(" ABCDE FGHJK ")).toBe("ABCDEFGHJK");
    expect(normalizeRecoveryCode("ABCDE-FGHJ")).toBeNull();
    expect(normalizeRecoveryCode("ABCDE-FGHJ0")).toBeNull(); // 0 not in alphabet
  });

  it("hashes deterministically, formatting-insensitively and with the key", () => {
    const h = hashRecoveryCode("ABCDE-FGHJK", KEY);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRecoveryCode("abcdefghjk", KEY)).toBe(h);
    expect(hashRecoveryCode("ABCDE-FGHJK", randomBytes(32))).not.toBe(h);
    expect(hashRecoveryCode("nope", KEY)).toBeNull();
  });
});

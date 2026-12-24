/**
 * @jest-environment node
 *
 * Lifecycle integration test for TOTP 2FA (issue #635):
 * enroll → confirm → login challenge → replay/recovery/lockout → disable.
 * Postgres and Redis are replaced by small in-memory fakes so the real service,
 * crypto and TOTP code run end to end.
 */
import { randomBytes } from "crypto";

process.env.TOTP_ENCRYPTION_KEY = randomBytes(32).toString("hex");

interface TotpRow {
  user_id: string;
  secret_encrypted: string;
  enabled_at: Date | null;
  last_used_step: number | null;
}
interface CodeRow {
  id: string;
  user_id: string;
  code_hash: string;
  used_at: Date | null;
}

const db = { totp: new Map<string, TotpRow>(), codes: [] as CodeRow[] };
const kv = new Map<string, string>();

function query(sql: string, params: unknown[] = []) {
  const s = sql.replace(/\s+/g, " ").trim();
  const uid = params[0] as string;
  const rows = (r: unknown[]) => ({ rows: r, rowCount: r.length });

  if (s.startsWith("SELECT 1 FROM user_totp")) {
    const r = db.totp.get(uid);
    return rows(r && r.enabled_at ? [{}] : []);
  }
  if (s.startsWith("SELECT secret_encrypted")) {
    const r = db.totp.get(uid);
    return rows(r ? [r] : []);
  }
  if (s.startsWith("SELECT COUNT(*)")) {
    const n = db.codes.filter((c) => c.user_id === uid && !c.used_at).length;
    return rows([{ count: String(n) }]);
  }
  if (s.startsWith("INSERT INTO user_totp")) {
    db.totp.set(uid, {
      user_id: uid,
      secret_encrypted: params[1] as string,
      enabled_at: null,
      last_used_step: null,
    });
    return { rows: [], rowCount: 1 };
  }
  if (s.startsWith("DELETE FROM user_recovery_codes")) {
    db.codes = db.codes.filter((c) => c.user_id !== uid);
    return { rows: [], rowCount: 1 };
  }
  if (s.startsWith("DELETE FROM user_totp")) {
    db.totp.delete(uid);
    return { rows: [], rowCount: 1 };
  }
  if (s.startsWith("INSERT INTO user_recovery_codes")) {
    db.codes.push({ id: String(db.codes.length + 1), user_id: uid, code_hash: params[1] as string, used_at: null });
    return { rows: [], rowCount: 1 };
  }
  if (s.startsWith("UPDATE user_totp SET enabled_at")) {
    const r = db.totp.get(uid);
    if (!r || r.enabled_at) return { rows: [], rowCount: 0 };
    r.enabled_at = new Date();
    r.last_used_step = params[1] as number;
    return { rows: [], rowCount: 1 };
  }
  if (s.startsWith("UPDATE user_totp SET last_used_step")) {
    const r = db.totp.get(uid);
    const step = params[1] as number;
    if (!r || (r.last_used_step !== null && r.last_used_step >= step)) return { rows: [], rowCount: 0 };
    r.last_used_step = step;
    return { rows: [], rowCount: 1 };
  }
  if (s.startsWith("UPDATE user_recovery_codes SET used_at")) {
    const c = db.codes.find((x) => x.user_id === uid && x.code_hash === params[1] && !x.used_at);
    if (!c) return { rows: [], rowCount: 0 };
    c.used_at = new Date();
    return { rows: [{ id: c.id }], rowCount: 1 };
  }
  throw new Error(`Unhandled SQL in test fake: ${s}`);
}

jest.mock("@/lib/db", () => ({ __esModule: true, default: { query: (...a: unknown[]) => query(...(a as [string, unknown[]])) } }));
jest.mock("@/lib/redis", () => ({
  withRedis: async (_op: string, fn: (r: unknown) => unknown) =>
    fn({
      get: async (k: string) => kv.get(k) ?? null,
      set: async (k: string, v: string) => void kv.set(k, v),
      del: async (k: string) => (kv.delete(k) ? 1 : 0),
      incr: async (k: string) => {
        const n = Number(kv.get(k) ?? 0) + 1;
        kv.set(k, String(n));
        return n;
      },
      expire: async () => 1,
    }),
}));
jest.mock("@/server/config", () => ({ serverConfig: { app: { name: "Lumigift" } } }));

import { generateTotp, decryptTotpSecret } from "@/lib/totp";
import {
  MAX_2FA_ATTEMPTS,
  beginEnrollment,
  completeLoginChallenge,
  confirmEnrollment,
  createLoginChallenge,
  disableTwoFactor,
  getTwoFactorStatus,
  isTwoFactorEnabled,
  verifyTwoFactorCode,
} from "../two-factor.service";

const USER = "user-1";
const STEP_MS = 30_000;

/** A code for the current step; `offset` steps back keeps replay tests distinct. */
const code = (secret: string, stepsBack = 0) => generateTotp(secret, Date.now() - stepsBack * STEP_MS);

beforeEach(() => {
  db.totp.clear();
  db.codes = [];
  kv.clear();
});

async function enroll() {
  const start = await beginEnrollment(USER, "+2348012345678");
  const recoveryCodes = await confirmEnrollment(USER, code(start.secret));
  return { ...start, recoveryCodes };
}

describe("enrollment", () => {
  it("returns a secret, otpauth URI and QR but leaves 2FA off until confirmed", async () => {
    const start = await beginEnrollment(USER, "+2348012345678");
    expect(start.otpauthUri).toContain(`secret=${start.secret}`);
    expect(start.qrSvg).toMatch(/^<svg /);
    expect(await isTwoFactorEnabled(USER)).toBe(false);
  });

  it("stores the secret encrypted at rest", async () => {
    const { secret } = await beginEnrollment(USER, "x");
    const stored = db.totp.get(USER)!.secret_encrypted;
    expect(stored).not.toContain(secret);
    expect(decryptTotpSecret(stored, USER)).toBe(secret);
  });

  it("rejects a wrong confirmation code and keeps 2FA off", async () => {
    await beginEnrollment(USER, "x");
    await expect(confirmEnrollment(USER, "000000")).rejects.toMatchObject({ httpStatus: 401 });
    expect(await isTwoFactorEnabled(USER)).toBe(false);
  });

  it("enables 2FA and issues 10 hashed single-use recovery codes", async () => {
    const { recoveryCodes } = await enroll();
    expect(await isTwoFactorEnabled(USER)).toBe(true);
    expect(recoveryCodes).toHaveLength(10);
    expect(db.codes).toHaveLength(10);
    for (const c of recoveryCodes) {
      expect(db.codes.some((r) => r.code_hash === c || r.code_hash.includes(c))).toBe(false);
    }
    expect(await getTwoFactorStatus(USER)).toEqual({ enabled: true, recoveryCodesRemaining: 10 });
  });

  it("cannot confirm twice or re-enroll while enabled", async () => {
    const { secret } = await enroll();
    await expect(confirmEnrollment(USER, code(secret, 1))).rejects.toMatchObject({ httpStatus: 409 });
    await expect(beginEnrollment(USER, "x")).rejects.toMatchObject({ httpStatus: 409 });
  });

  it("the code used to confirm cannot be replayed at login", async () => {
    const start = await beginEnrollment(USER, "x");
    await confirmEnrollment(USER, code(start.secret));
    const challenge = await createLoginChallenge(USER);
    expect(await completeLoginChallenge(challenge, code(start.secret))).toEqual({ ok: false, reason: "invalid_code" });
  });
});

describe("login challenge", () => {
  it("completes with a valid TOTP code and is single use", async () => {
    const { secret } = await enroll();
    const challenge = await createLoginChallenge(USER);
    // The confirmation consumed the current step; use the next valid (future) step.
    const next = generateTotp(secret, Date.now() + STEP_MS);
    expect(await completeLoginChallenge(challenge, next)).toEqual({ ok: true, userId: USER });
    expect(await completeLoginChallenge(challenge, next)).toEqual({ ok: false, reason: "invalid_challenge" });
  });

  it("rejects an unknown challenge token", async () => {
    expect(await completeLoginChallenge("nope", "123456")).toEqual({ ok: false, reason: "invalid_challenge" });
  });

  it("does not store the raw challenge token in Redis", async () => {
    const token = await createLoginChallenge(USER);
    expect([...kv.keys()].some((k) => k.includes(token))).toBe(false);
  });

  it("accepts a recovery code exactly once", async () => {
    const { recoveryCodes } = await enroll();
    const first = await completeLoginChallenge(await createLoginChallenge(USER), recoveryCodes[0].toLowerCase());
    expect(first).toEqual({ ok: true, userId: USER });
    const again = await completeLoginChallenge(await createLoginChallenge(USER), recoveryCodes[0]);
    expect(again).toEqual({ ok: false, reason: "invalid_code" });
    expect((await getTwoFactorStatus(USER)).recoveryCodesRemaining).toBe(9);
  });

  it("locks out after too many wrong codes and destroys the challenge", async () => {
    await enroll();
    const challenge = await createLoginChallenge(USER);
    for (let i = 0; i < MAX_2FA_ATTEMPTS; i++) {
      expect(await completeLoginChallenge(challenge, "000000")).toEqual({ ok: false, reason: "invalid_code" });
    }
    expect(await completeLoginChallenge(challenge, "000000")).toEqual({ ok: false, reason: "locked" });
    expect(await completeLoginChallenge(challenge, "000000")).toEqual({ ok: false, reason: "invalid_challenge" });
  });

  it("the attempt budget also blocks a correct code once exhausted", async () => {
    const { secret } = await enroll();
    for (let i = 0; i < MAX_2FA_ATTEMPTS; i++) {
      await expect(verifyTwoFactorCode(USER, "000000")).rejects.toMatchObject({ httpStatus: 401 });
    }
    await expect(verifyTwoFactorCode(USER, generateTotp(secret, Date.now() + STEP_MS))).rejects.toMatchObject({
      httpStatus: 429,
    });
  });
});

describe("disable (re-authentication)", () => {
  it("requires a valid code", async () => {
    await enroll();
    await expect(disableTwoFactor(USER, "000000")).rejects.toMatchObject({ httpStatus: 401 });
    expect(await isTwoFactorEnabled(USER)).toBe(true);
  });

  it("removes the secret and recovery codes with a valid code", async () => {
    const { secret } = await enroll();
    await disableTwoFactor(USER, generateTotp(secret, Date.now() + STEP_MS));
    expect(await isTwoFactorEnabled(USER)).toBe(false);
    expect(db.totp.has(USER)).toBe(false);
    expect(db.codes).toHaveLength(0);
  });

  it("works with a recovery code", async () => {
    const { recoveryCodes } = await enroll();
    await disableTwoFactor(USER, recoveryCodes[3]);
    expect(await isTwoFactorEnabled(USER)).toBe(false);
  });

  it("refuses when 2FA is not enabled", async () => {
    await expect(disableTwoFactor(USER, "123456")).rejects.toMatchObject({ httpStatus: 409 });
  });

  it("allows re-enrolling afterwards with a fresh secret", async () => {
    const first = await enroll();
    await disableTwoFactor(USER, first.recoveryCodes[0]);
    const second = await beginEnrollment(USER, "x");
    expect(second.secret).not.toBe(first.secret);
  });
});

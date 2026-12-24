/**
 * @jest-environment node
 *
 * Unit tests for src/server/services/invitation.service.ts (issue #723).
 *
 * Covers the invitation claim-link contract:
 *  - the token is a signed HS256 JWT carrying the gift ID and recipient phone hash
 *  - invitations expire after 7 days
 *  - validation rejects tampered/expired/forged/claimed/mismatched invitations
 *  - claiming is single-use (guarded UPDATE), with rollback support
 *
 * The DB pool and server config are mocked; the JWT primitives run for real.
 */

jest.mock("@/server/config", () => ({
  __esModule: true,
  serverConfig: {
    app: { url: "http://localhost:3000", name: "Lumigift" },
    auth: {
      secret: "unit-test-secret-value-with-at-least-32-chars",
      secretPrevious: "",
      rotationGraceHours: 24,
      csrfSecret: "unit-test-csrf-secret-with-32-characters",
    },
  },
}));

jest.mock("@/lib/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));

import { createHmac } from "crypto";
import {
  createGiftInvitation,
  validateInvitationToken,
  acceptInvitation,
  claimInvitation,
  resetInvitationToPending,
  getInvitationByPhoneAndGift,
  INVITATION_TTL_DAYS,
} from "../invitation.service";

// The factory mock exposes the pool under `default`; requireMock resolves the
// interop shape reliably regardless of the transform in use.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dbMockModule = jest.requireMock("@/lib/db") as any;
const queryMock = (dbMockModule.default ?? dbMockModule).query as jest.Mock;

const SECRET = "unit-test-secret-value-with-at-least-32-chars";

const GIFT_ID = "11111111-2222-3333-4444-555555555555";
const PHONE = "+2348012345678";
const PHONE_HASH = "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8";
const ROW_ID = "row-invitation-1";

/** Decodes the payload segment of a compact JWT without verifying it. */
function decodePayload(token: string): Record<string, unknown> {
  const [, payload] = token.split(".");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

/** Signs a compact HS256 JWT with an arbitrary secret and claims. */
function forgeToken(
  claims: Record<string, unknown>,
  secret: string,
  expiresInSeconds: number
): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + expiresInSeconds })
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  return `${signingInput}.${createHmac("sha256", secret).update(signingInput).digest("base64url")}`;
}

/** Stages the next pool.query response. */
function nextRow<T extends Record<string, unknown>>(row: T | null): void {
  queryMock.mockResolvedValueOnce({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("createGiftInvitation", () => {
  it("returns a signed JWT containing the gift ID and recipient phone hash", async () => {
    nextRow({});

    const token = await createGiftInvitation(GIFT_ID, PHONE_HASH, PHONE);

    // Compact JWT shape: header.payload.signature
    expect(token.split(".")).toHaveLength(3);

    const claims = decodePayload(token);
    expect(claims.giftId).toBe(GIFT_ID);
    expect(claims.ph).toBe(PHONE_HASH);
    expect(claims.jti).toBeTruthy();
    expect(claims.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("persists the invitation with a 7-day expiry", async () => {
    nextRow({});
    const before = Date.now();

    const token = await createGiftInvitation(GIFT_ID, PHONE_HASH, PHONE);

    expect(queryMock).toHaveBeenCalledTimes(1);
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain("INSERT INTO gift_invitations");
    expect(params[1]).toBe(GIFT_ID);
    expect(params[2]).toBe(PHONE_HASH);
    expect(params[3]).toBe(PHONE);
    // The stored token is the same signed JWT handed back to the caller.
    expect(params[4]).toBe(token);

    const storedExpiry = params[5] as Date;
    const sevenDaysMs = INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;
    const offset = storedExpiry.getTime() - before;
    expect(offset).toBeGreaterThan(sevenDaysMs - 60_000);
    expect(offset).toBeLessThan(sevenDaysMs + 60_000);
    expect(INVITATION_TTL_DAYS).toBe(7);
  });
});

describe("validateInvitationToken", () => {
  const futureExpiry = () => new Date(Date.now() + 6 * 24 * 60 * 60 * 1000);

  function validToken(expiresInSeconds = 6 * 24 * 60 * 60): string {
    return forgeToken({ giftId: GIFT_ID, ph: PHONE_HASH, jti: ROW_ID }, SECRET, expiresInSeconds);
  }

  function stageValidRow(token: string) {
    nextRow({
      id: ROW_ID,
      gift_id: GIFT_ID,
      recipient_phone_hash: PHONE_HASH,
      recipient_phone: PHONE,
      token,
      expires_at: futureExpiry(),
    });
  }

  it("resolves invitation details for a valid, pending invitation", async () => {
    const token = validToken();
    stageValidRow(token);

    const result = await validateInvitationToken(token);
    expect(result).toEqual({
      id: ROW_ID,
      giftId: GIFT_ID,
      recipientPhoneHash: PHONE_HASH,
      recipientPhone: PHONE,
      expiresAt: expect.any(Date),
    });
    expect(queryMock.mock.calls[0][0]).toContain("status = 'pending'");
  });

  it("rejects a tampered token without touching the database", async () => {
    const token = validToken();
    const tampered = `${token.slice(0, -4)}AAAA`;

    expect(await validateInvitationToken(tampered)).toBeNull();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("rejects an expired token (past its 7-day exp)", async () => {
    const expired = forgeToken(
      { giftId: GIFT_ID, ph: PHONE_HASH, jti: ROW_ID },
      SECRET,
      -60 // exp already in the past
    );

    expect(await validateInvitationToken(expired)).toBeNull();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("rejects a token signed with a different secret", async () => {
    const forged = forgeToken(
      { giftId: GIFT_ID, ph: PHONE_HASH, jti: ROW_ID },
      "an-attacker-controlled-secret-value",
      7 * 24 * 60 * 60
    );

    expect(await validateInvitationToken(forged)).toBeNull();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed non-JWT token", async () => {
    expect(await validateInvitationToken("not-a-jwt")).toBeNull();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("rejects when no pending invitation row exists (already claimed or expired)", async () => {
    const token = validToken();
    nextRow(null);

    expect(await validateInvitationToken(token)).toBeNull();
  });

  it("rejects when the stored row belongs to a different gift or phone hash", async () => {
    const token = validToken();
    nextRow({
      id: ROW_ID,
      gift_id: "99999999-9999-9999-9999-999999999999",
      recipient_phone_hash: "deadbeef",
      recipient_phone: PHONE,
      token,
      expires_at: futureExpiry(),
    });

    expect(await validateInvitationToken(token)).toBeNull();
  });
});

describe("single-claim enforcement", () => {
  it("claimInvitation only consumes pending/accepted rows", async () => {
    queryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    expect(await claimInvitation(ROW_ID)).toBe(true);
    const [sql] = queryMock.mock.calls[0];
    expect(sql).toContain("status IN ('pending', 'accepted')");
  });

  it("claimInvitation returns false when the invitation was already used", async () => {
    queryMock.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    expect(await claimInvitation(ROW_ID)).toBe(false);
  });

  it("resetInvitationToPending restores a claimed invitation after payout failure", async () => {
    queryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    await resetInvitationToPending(ROW_ID);
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain("status = 'claimed'");
    expect(params[0]).toBe(ROW_ID);
  });

  it("acceptInvitation only transitions pending rows", async () => {
    queryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    expect(await acceptInvitation(ROW_ID)).toBe(true);
    const [sql] = queryMock.mock.calls[0];
    expect(sql).toContain("status = 'pending'");
  });

  it("getInvitationByPhoneAndGift only returns claimable invitations", async () => {
    nextRow({ id: ROW_ID, status: "pending" });

    const result = await getInvitationByPhoneAndGift(PHONE, GIFT_ID);
    expect(result).toEqual({ id: ROW_ID, status: "pending" });
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain("status IN ('pending', 'accepted')");
    expect(params).toEqual([PHONE, GIFT_ID]);
  });
});

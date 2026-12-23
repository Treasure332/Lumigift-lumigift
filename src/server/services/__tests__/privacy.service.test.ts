/**
 * @jest-environment node
 *
 * Unit tests for src/server/services/privacy.service.ts (Issue #145).
 */

import type { Gift } from "@/types";

const mockClient = { query: jest.fn(), release: jest.fn() };
const mockCancelGift = jest.fn();

jest.mock("@/lib/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), connect: jest.fn() },
}));
jest.mock("@/lib/otp", () => ({ verifyOtp: jest.fn() }));
jest.mock("../audit.service", () => ({ createAuditLog: jest.fn() }));
jest.mock("../cancellation.service", () => ({
  CANCELLABLE_STATUSES: new Set(["draft", "pending_payment", "funded", "locked", "unlocked"]),
  cancelGiftForSender: (...args: unknown[]) => mockCancelGift(...args),
}));
jest.mock("../gift.service", () => ({
  getGiftsBySender: jest.fn(),
  getGiftsByRecipient: jest.fn(),
  hashPhone: (p: string) => `hash(${p})`,
}));
jest.mock("../transaction-history.service", () => ({
  getTransactionHistoryByCursor: jest.fn().mockResolvedValue({
    items: [],
    nextCursor: null,
    hasMore: false,
    limit: 50,
  }),
}));

import pool from "@/lib/db";
import { verifyOtp } from "@/lib/otp";
import { createAuditLog } from "../audit.service";
import { getGiftsBySender, getGiftsByRecipient } from "../gift.service";
import { getTransactionHistoryByCursor } from "../transaction-history.service";
import { deleteUserData, exportUserData, requestUserDataExport } from "../privacy.service";

const mockQuery = pool.query as jest.Mock;
const mockConnect = pool.connect as jest.Mock;
const mockVerify = verifyOtp as jest.Mock;
const mockAudit = createAuditLog as jest.Mock;
const mockBySender = getGiftsBySender as jest.Mock;
const mockByRecipient = getGiftsByRecipient as jest.Mock;
const mockTransactions = getTransactionHistoryByCursor as jest.Mock;

const CTX = { userId: "user-1", phone: "+2348012345678", ipAddress: "1.2.3.4", userAgent: "jest" };

function makeGift(overrides: Partial<Gift> = {}): Gift {
  return {
    id: "gift-1",
    senderId: "user-1",
    recipientPhoneHash: "hash",
    recipientName: "Ada",
    amountNgn: 5000,
    amountUsdc: "3.0000000",
    unlockAt: new Date(),
    status: "claimed",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function auditEvents(): string[] {
  return mockAudit.mock.calls.map(([e]) => e.eventType);
}

function dsrInserts(): unknown[][] {
  return mockQuery.mock.calls
    .filter(([sql]) => String(sql).includes("INSERT INTO data_subject_requests"))
    .map(([, params]) => params);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockResolvedValue({ rows: [] });
  mockConnect.mockResolvedValue(mockClient);
  mockClient.query.mockResolvedValue({ rows: [] });
  mockBySender.mockResolvedValue([]);
  mockByRecipient.mockResolvedValue([]);
  mockCancelGift.mockResolvedValue({ status: "cancelled" });
  mockTransactions.mockResolvedValue({
    items: [],
    nextCursor: null,
    hasMore: false,
    limit: 50,
  });
});

describe("exportUserData", () => {
  it("returns the user's data, strips other people's identifiers, and audits the request", async () => {
    mockQuery.mockImplementation(async (sql: string) =>
      sql.includes("FROM users") ? { rows: [{ id: "user-1", phone: CTX.phone }] } : { rows: [] }
    );
    mockBySender.mockResolvedValue([makeGift()]);
    mockByRecipient.mockResolvedValue([makeGift({ id: "gift-2", senderId: "someone-else" })]);

    const data = await exportUserData(CTX);

    expect(data.profile).toEqual({ id: "user-1", phone: CTX.phone });
    expect(data.giftsSent).toHaveLength(1);
    expect(data.giftsSent[0]).not.toHaveProperty("recipientPhoneHash");
    expect(data.giftsReceived[0]).not.toHaveProperty("senderId");
    expect(data.giftsReceived[0]).not.toHaveProperty("recipientPhoneHash");
    expect(auditEvents()).toEqual(["data_export_requested"]);
    expect(dsrInserts()[0]).toEqual(["user-1", "export", "completed", null, "1.2.3.4", "jest"]);
  });

  it("only ever queries by the caller's own user ID", async () => {
    await exportUserData(CTX);
    for (const [, params] of mockQuery.mock.calls) {
      if (params) expect(params[0]).toBe("user-1");
    }
  });

  it("rejects export without fresh OTP and records the failed request", async () => {
    mockVerify.mockResolvedValue({ success: false, locked: false, message: "Invalid OTP." });

    await expect(requestUserDataExport(CTX, "000000")).rejects.toMatchObject({
      code: "VERIFICATION_FAILED",
      httpStatus: 401,
    });

    expect(dsrInserts()[0]).toEqual(
      expect.arrayContaining(["user-1", "export", "rejected", "verification_failed"])
    );
    expect(auditEvents()).toEqual(["data_export_rejected"]);
    expect(mockTransactions).not.toHaveBeenCalled();
  });

  it("includes every transaction page in the export", async () => {
    mockTransactions
      .mockResolvedValueOnce({
        items: Array.from({ length: 50 }, (_, index) => ({ giftId: `gift-${index}` })),
        nextCursor: "next-page",
        hasMore: true,
        limit: 50,
      })
      .mockResolvedValueOnce({
        items: [{ giftId: "gift-50" }],
        nextCursor: null,
        hasMore: false,
        limit: 50,
      });

    const data = await exportUserData(CTX);

    expect(data.transactions).toHaveLength(51);
    expect(mockTransactions).toHaveBeenNthCalledWith(2, "user-1", {
      cursor: "next-page",
      limit: 50,
    });
  });
});

describe("deleteUserData", () => {
  it("rejects and audits when the OTP is wrong, without touching data", async () => {
    mockVerify.mockResolvedValue({ success: false, locked: false, message: "Invalid OTP." });

    await expect(deleteUserData(CTX, "000000")).rejects.toMatchObject({
      code: "VERIFICATION_FAILED",
    });
    expect(mockConnect).not.toHaveBeenCalled();
    expect(auditEvents()).toEqual(["data_deletion_requested", "data_deletion_rejected"]);
    expect(dsrInserts()[0]).toEqual(
      expect.arrayContaining(["deletion", "rejected", "verification_failed"])
    );
  });

  it("cancels active gifts before anonymising the account", async () => {
    mockVerify.mockResolvedValue({ success: true });
    mockBySender.mockResolvedValue([
      makeGift({ id: "gift-active", status: "locked" }),
      makeGift({ id: "gift-claimed", status: "claimed" }),
    ]);

    const result = await deleteUserData(CTX, "123456");

    expect(result).toEqual({ cancelledGifts: 1 });
    expect(mockCancelGift).toHaveBeenCalledTimes(1);
    expect(mockCancelGift).toHaveBeenCalledWith(expect.objectContaining({ id: "gift-active" }));
    expect(mockClient.query.mock.calls.some(([sql]) => String(sql).includes("UPDATE users"))).toBe(
      true
    );
  });

  it("does not anonymise the account when cancelling or refunding a gift fails", async () => {
    mockVerify.mockResolvedValue({ success: true });
    mockBySender.mockResolvedValue([makeGift({ id: "gift-active", status: "locked" })]);
    mockCancelGift.mockRejectedValue(new Error("refund provider unavailable"));

    await expect(deleteUserData(CTX, "123456")).rejects.toMatchObject({
      code: "GIFT_CANCELLATION_FAILED",
      httpStatus: 502,
    });

    expect(mockConnect).not.toHaveBeenCalled();
    expect(dsrInserts()[0]).toEqual(
      expect.arrayContaining(["deletion", "rejected", "gift_cancellation_failed"])
    );
  });

  it("erases PII in a transaction but never deletes audit logs or gifts", async () => {
    mockVerify.mockResolvedValue({ success: true });
    mockBySender.mockResolvedValue([makeGift({ status: "claimed" })]);

    await deleteUserData(CTX, "123456");

    const sql = mockClient.query.mock.calls.map(([s]) => String(s));
    expect(sql[0]).toBe("BEGIN");
    expect(sql[sql.length - 1]).toBe("COMMIT");
    expect(sql.some((s) => s.includes("UPDATE users"))).toBe(true);
    expect(sql.some((s) => /DELETE FROM (audit_logs|gifts)\b/.test(s))).toBe(false);
    expect(sql.some((s) => s.includes("UPDATE gifts"))).toBe(true);
    expect(sql.some((s) => s.includes("INSERT INTO account_deletion_log"))).toBe(true);
    expect(auditEvents()).toEqual(["data_deletion_requested", "data_deletion_completed"]);
    expect(mockClient.release).toHaveBeenCalled();
  });

  it("rolls back when a statement fails", async () => {
    mockVerify.mockResolvedValue({ success: true });
    mockClient.query.mockImplementation(async (s: string) => {
      if (s.includes("UPDATE users")) throw new Error("db down");
      return { rows: [] };
    });

    await expect(deleteUserData(CTX, "123456")).rejects.toThrow("db down");
    expect(mockClient.query).toHaveBeenCalledWith("ROLLBACK");
    expect(auditEvents()).not.toContain("data_deletion_completed");
  });
});

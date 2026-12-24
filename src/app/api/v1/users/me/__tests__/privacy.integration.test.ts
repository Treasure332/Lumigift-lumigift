/**
 * @jest-environment node
 *
 * API-to-service integration tests for subject export and account erasure.
 * Database, OTP, Redis, notification, and payment-provider boundaries are
 * mocked; the route and privacy service logic run together.
 */

import { NextRequest } from "next/server";
import type { Gift } from "@/types";

const mockSession = jest.fn();
const mockQuery = jest.fn();
const mockConnect = jest.fn();
const mockClientQuery = jest.fn();
const mockVerifyOtp = jest.fn();
const mockGetGiftsBySender = jest.fn();
const mockGetGiftsByRecipient = jest.fn();
const mockCancelGift = jest.fn();
const mockTransactions = jest.fn();
const mockAudit = jest.fn();
const mockSendNotification = jest.fn();
const mockRedisSet = jest.fn();

jest.mock("next-auth", () => ({ getServerSession: (...args: unknown[]) => mockSession(...args) }));
jest.mock("@/lib/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/db", () => ({
  __esModule: true,
  default: {
    query: (...args: unknown[]) => mockQuery(...args),
    connect: (...args: unknown[]) => mockConnect(...args),
  },
}));
jest.mock("@/lib/otp", () => ({ verifyOtp: (...args: unknown[]) => mockVerifyOtp(...args) }));
jest.mock("@/server/middleware", () => ({
  validateBody: jest.requireActual("@/server/middleware/validate").validateBody,
  withErrorHandler: (handler: unknown) => handler,
  withCsrf: (handler: unknown) => handler,
  rateLimit: () => true,
}));
jest.mock("@/server/services/cancellation.service", () => ({
  CANCELLABLE_STATUSES: new Set(["draft", "pending_payment", "funded", "locked", "unlocked"]),
  cancelGiftForSender: (...args: unknown[]) => mockCancelGift(...args),
}));
jest.mock("@/server/services/gift.service", () => ({
  getGiftsBySender: (...args: unknown[]) => mockGetGiftsBySender(...args),
  getGiftsByRecipient: (...args: unknown[]) => mockGetGiftsByRecipient(...args),
  hashPhone: (phone: string) => `hash(${phone})`,
}));
jest.mock("@/server/services/transaction-history.service", () => ({
  getTransactionHistoryByCursor: (...args: unknown[]) => mockTransactions(...args),
}));
jest.mock("@/server/services/audit.service", () => ({
  createAuditLog: (...args: unknown[]) => mockAudit(...args),
}));
jest.mock("@/server/services/notification.service", () => ({
  NotificationChannel: { Email: "email" },
  sendNotification: (...args: unknown[]) => mockSendNotification(...args),
}));
jest.mock("@/lib/redis", () => ({
  getRedisClient: async () => ({ set: (...args: unknown[]) => mockRedisSet(...args) }),
}));

import { POST as exportPOST } from "../data-export/route";
import { DELETE as deleteMe } from "../route";

const USER = { id: "user-privacy", phone: "+2348012345678" };
const DB_CLIENT = { query: (...args: unknown[]) => mockClientQuery(...args), release: jest.fn() };

function request(url: string, method: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function gift(id: string, status: Gift["status"]): Gift {
  return {
    id,
    senderId: USER.id,
    recipientPhoneHash: "recipient-hash",
    recipientName: "Gift recipient",
    amountNgn: 5000,
    amountUsdc: "3.0000000",
    unlockAt: new Date("2026-12-31T00:00:00.000Z"),
    status,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSession.mockResolvedValue({ user: USER });
  mockVerifyOtp.mockResolvedValue({ success: true });
  mockQuery.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM users")) {
      return {
        rows: [{ id: USER.id, phone: USER.phone, name: "Alice", email: "alice@example.com" }],
      };
    }
    return { rows: [] };
  });
  mockConnect.mockResolvedValue(DB_CLIENT);
  mockClientQuery.mockResolvedValue({ rows: [], rowCount: 1 });
  mockGetGiftsBySender.mockResolvedValue([]);
  mockGetGiftsByRecipient.mockResolvedValue([]);
  mockCancelGift.mockResolvedValue({ status: "cancelled" });
  mockTransactions.mockResolvedValue({
    items: [{ giftId: "gift-exported", amount: 5000, provider: "paystack" }],
    nextCursor: null,
    hasMore: false,
    limit: 50,
  });
  mockAudit.mockResolvedValue("audit-id");
  mockSendNotification.mockResolvedValue(undefined);
  mockRedisSet.mockResolvedValue("OK");
});

describe("data subject API requests", () => {
  it("does not start an export when no email address is on file", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ email: null }] });

    const response = await exportPOST(
      request("https://app.test/api/v1/users/me/data-export", "POST", {
        confirmOtp: "123456",
      })
    );

    expect(response.status).toBe(409);
    expect(mockVerifyOtp).not.toHaveBeenCalled();
    expect(mockRedisSet).not.toHaveBeenCalled();
    expect(mockSendNotification).not.toHaveBeenCalled();
  });

  it("authenticates, builds, stores, and emails a ZIP export", async () => {
    const response = await exportPOST(
      request("https://app.test/api/v1/users/me/data-export", "POST", {
        confirmOtp: "123456",
      })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mockVerifyOtp).toHaveBeenCalledWith(USER.phone, "123456");
    expect(mockRedisSet).toHaveBeenCalledWith(
      expect.stringMatching(`^data-export:${USER.id}:`),
      expect.stringContaining("zipBase64"),
      { EX: 3600 }
    );
    expect(mockSendNotification).toHaveBeenCalledWith(
      "email",
      expect.objectContaining({ to: "alice@example.com", downloadUrl: body.data.downloadUrl }),
      expect.any(Object)
    );
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "data_export_requested", userId: USER.id })
    );
  });

  it("cancels cancellable gifts and anonymises the account on deletion", async () => {
    mockGetGiftsBySender.mockResolvedValue([
      gift("gift-pending", "pending_payment"),
      gift("gift-locked", "locked"),
      gift("gift-claimed", "claimed"),
    ]);

    const response = await deleteMe(
      request("https://app.test/api/v1/users/me", "DELETE", {
        confirmOtp: "654321",
      })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ deleted: true, cancelledGifts: 2 });
    expect(mockVerifyOtp).toHaveBeenCalledWith(USER.phone, "654321");
    expect(mockCancelGift).toHaveBeenCalledTimes(2);
    expect(mockCancelGift).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: "gift-pending" })
    );
    expect(mockCancelGift).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: "gift-locked" })
    );
    expect(mockClientQuery).toHaveBeenCalledWith(
      expect.stringContaining("SET phone = 'deleted:' || id"),
      [USER.id]
    );
    expect(mockClientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO account_deletion_log"),
      expect.arrayContaining([USER.id, expect.any(String), 2, null, null])
    );
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO data_subject_requests"),
      expect.arrayContaining([USER.id, "deletion", "completed"])
    );
    expect(response.headers.get("set-cookie")).toMatch(/max-age=0/i);
  });
});

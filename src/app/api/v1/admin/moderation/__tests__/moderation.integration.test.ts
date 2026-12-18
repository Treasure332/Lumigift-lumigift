/**
 * @jest-environment node
 *
 * Moderation route tests cover role-gated access, report resolution, audit,
 * cancellation, bans, and sender notifications.
 */

import { NextRequest } from "next/server";
import { GET, POST } from "../route";
import {
  getModerationQueue,
  getModerationReport,
  reportMessage,
  resolveReport,
} from "@/server/services/moderation.service";
import { createAuditLog } from "@/server/services/audit.service";
import { sendModerationNoticeEmail } from "@/lib/email";
import { getGiftById } from "@/server/services/gift.service";
import { cancelGiftForSender } from "@/server/services/cancellation.service";
import type { MessageReport } from "@/types";

const mockGetServerSession = jest.fn();
const mockQuery = jest.fn();

jest.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
jest.mock("@/lib/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/db", () => ({
  __esModule: true,
  default: { query: (...args: unknown[]) => mockQuery(...args) },
}));
jest.mock("@/server/services/moderation.service", () => ({
  getModerationQueue: jest.fn(),
  getModerationReport: jest.fn(),
  reportMessage: jest.fn(),
  resolveReport: jest.fn(),
}));
jest.mock("@/server/services/audit.service", () => ({ createAuditLog: jest.fn() }));
jest.mock("@/lib/email", () => ({ sendModerationNoticeEmail: jest.fn() }));
jest.mock("@/server/services/gift.service", () => ({ getGiftById: jest.fn() }));
jest.mock("@/server/services/cancellation.service", () => ({ cancelGiftForSender: jest.fn() }));

type QueueReport = MessageReport & {
  giftStatus: string | null;
  giftMessage: string | null;
  senderId: string | null;
  senderName: string | null;
  senderEmail: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
};

const reports = new Map<string, QueueReport>();
const sampleSender = {
  senderId: "sender-1",
  senderName: "Sender",
  senderEmail: "sender@example.com",
  reporterName: "Reporter",
  reporterEmail: "reporter@example.com",
};

function makeReport(giftId: string, reason: string): QueueReport {
  const report: QueueReport = {
    id: `report-${giftId}`,
    giftId,
    reporterId: "reporter-1",
    reason,
    status: "pending",
    createdAt: new Date(),
    giftStatus: "locked",
    giftMessage: "Gift message",
    ...sampleSender,
  };
  reports.set(report.id, report);
  return report;
}

function asUser(id: string, role: "admin" | "user") {
  mockGetServerSession.mockResolvedValue({ user: { id } });
  mockQuery.mockImplementation((sql: string) => {
    if (sql.includes("SELECT role, is_banned")) {
      return Promise.resolve({ rows: [{ role, is_banned: false }] });
    }
    if (sql.includes("UPDATE users SET is_banned")) {
      return Promise.resolve({ rows: [], rowCount: 1 });
    }
    return Promise.resolve({ rows: [] });
  });
}

function getQueue() {
  return GET(new NextRequest("http://localhost/api/v1/admin/moderation"));
}

function resolve(reportId: string, action: string) {
  return POST(
    new NextRequest("http://localhost/api/v1/admin/moderation", {
      method: "POST",
      body: JSON.stringify({ reportId, action }),
      headers: { "content-type": "application/json" },
    })
  );
}

async function findReport(id: string): Promise<QueueReport | undefined> {
  const res = await getQueue();
  const json = await res.json();
  return (json.data as QueueReport[]).find((report) => report.id === id);
}

beforeEach(() => {
  jest.clearAllMocks();
  reports.clear();

  jest.mocked(reportMessage).mockImplementation(async (giftId, reporterId, reason) => ({
    id: `report-${giftId}`,
    giftId,
    reporterId,
    reason,
    status: "pending",
    createdAt: new Date(),
  }));
  jest.mocked(getModerationQueue).mockImplementation(async () => [...reports.values()]);
  jest.mocked(getModerationReport).mockImplementation(async (id) => reports.get(id) ?? null);
  jest.mocked(resolveReport).mockImplementation(async (id, action) => {
    const report = reports.get(id);
    if (!report || report.status !== "pending") return null;
    const resolved = { ...report, status: "resolved" as const, action, resolvedAt: new Date() };
    reports.set(id, resolved);
    return resolved;
  });
  jest.mocked(createAuditLog).mockResolvedValue("audit-id");
  jest.mocked(sendModerationNoticeEmail).mockResolvedValue();
  jest.mocked(cancelGiftForSender).mockResolvedValue({} as never);
});

describe("/api/v1/admin/moderation", () => {
  it("lists pending reports with gift and reporter information", async () => {
    const report = makeReport("gift-flag", "spam");
    asUser("admin-1", "admin");

    const found = await findReport(report.id);
    expect(found).toMatchObject({
      status: "pending",
      giftId: "gift-flag",
      reason: "spam",
      reporterEmail: "reporter@example.com",
      senderEmail: "sender@example.com",
    });
  });

  it("approves a report, records an audit event, and emails the sender", async () => {
    const report = makeReport("gift-approve", "looks off");
    asUser("admin-1", "admin");

    const res = await resolve(report.id, "approved");
    expect(res.status).toBe(200);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "moderation_report_dismissed",
        metadata: expect.objectContaining({ adminId: "admin-1", reportId: report.id }),
      })
    );
    expect(sendModerationNoticeEmail).toHaveBeenCalledWith(
      "sender@example.com",
      "Sender",
      "approved"
    );
    await expect(findReport(report.id)).resolves.toMatchObject({
      status: "resolved",
      action: "approved",
    });
  });

  it("warns a sender and writes a moderation audit event", async () => {
    const report = makeReport("gift-warn", "spam");
    asUser("admin-1", "admin");

    const res = await resolve(report.id, "warned");

    expect(res.status).toBe(200);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "moderation_sender_warned" })
    );
    expect(sendModerationNoticeEmail).toHaveBeenCalledWith(
      "sender@example.com",
      "Sender",
      "warned"
    );
  });

  it("cancels the gift and records the moderation action", async () => {
    const report = makeReport("gift-cancel", "spam");
    asUser("admin-1", "admin");
    jest.mocked(getGiftById).mockResolvedValue({ id: report.giftId } as never);

    const res = await resolve(report.id, "cancelled");

    expect(res.status).toBe(200);
    expect(cancelGiftForSender).toHaveBeenCalledWith(
      expect.objectContaining({ id: report.giftId }),
      "admin"
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "moderation_gift_cancelled" })
    );
  });

  it("bans the sender and records the moderation action", async () => {
    const report = makeReport("gift-ban", "spam");
    asUser("admin-1", "admin");

    const res = await resolve(report.id, "banned");

    expect(res.status).toBe(200);
    expect(mockQuery).toHaveBeenCalledWith(
      "UPDATE users SET is_banned = TRUE WHERE id = $1 AND is_banned = FALSE",
      [report.senderId]
    );
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "moderation_sender_banned" })
    );
    expect(sendModerationNoticeEmail).toHaveBeenCalledWith(
      "sender@example.com",
      "Sender",
      "banned"
    );
  });

  it("rejects non-admin callers on GET and POST", async () => {
    const report = makeReport("gift-forbidden", "spam");
    asUser("user-1", "user");

    expect((await getQueue()).status).toBe(403);
    expect((await resolve(report.id, "approved")).status).toBe(403);
  });

  it("rejects unauthenticated callers", async () => {
    mockGetServerSession.mockResolvedValue(null);
    expect((await getQueue()).status).toBe(401);
  });

  it("returns 404 for an unknown report", async () => {
    asUser("admin-1", "admin");
    expect((await resolve("missing-report", "approved")).status).toBe(404);
  });
});

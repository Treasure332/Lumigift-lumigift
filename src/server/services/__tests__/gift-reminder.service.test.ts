import pool from "@/lib/db";
import { sendNotification } from "@/server/services/notification.service";
import { processGiftClaimReminders } from "../gift-reminder.service";

const mockClient = {
  query: jest.fn(),
  release: jest.fn(),
};

jest.mock("@/lib/db", () => ({
  __esModule: true,
  default: { connect: jest.fn() },
}));

jest.mock("@/server/services/notification.service", () => ({
  NotificationChannel: { Sms: "sms", Email: "email" },
  sendNotification: jest.fn(),
}));

const mockPool = pool as unknown as { connect: jest.Mock };
const mockSendNotification = sendNotification as jest.Mock;

const dueGift = {
  id: "gift-123",
  phone: "+2348012345678",
  email: "recipient@example.com",
  amount_usdc: "12.5000000",
  sms_enabled: true,
  email_enabled: true,
};

describe("processGiftClaimReminders", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPool.connect.mockResolvedValue(mockClient);
    mockClient.query.mockImplementation((sql: string) => {
      if (sql.includes("reminder_24h_sent_at IS NULL")) {
        return Promise.resolve({ rows: [dueGift] });
      }
      if (sql.includes("reminder_48h_sent_at IS NULL")) {
        return Promise.resolve({ rows: [{ ...dueGift, id: "gift-456" }] });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    mockSendNotification.mockResolvedValue({ status: "sent" });
  });

  it("sends both reminder stages over enabled channels and records completion", async () => {
    const now = new Date("2026-12-18T08:00:00.000Z");

    const sent = await processGiftClaimReminders(now);

    expect(sent).toBe(2);
    expect(mockSendNotification).toHaveBeenCalledTimes(4);
    expect(mockSendNotification).toHaveBeenNthCalledWith(
      1,
      "sms",
      expect.objectContaining({ type: "gift_claim_reminder", reminderNumber: 1 }),
      { dedupKey: "gift-claim-reminder:gift-123:24h:sms" }
    );
    expect(mockSendNotification).toHaveBeenNthCalledWith(
      3,
      "sms",
      expect.objectContaining({ type: "gift_claim_reminder", reminderNumber: 2 }),
      { dedupKey: "gift-claim-reminder:gift-456:48h:sms" }
    );
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining("SET reminder_24h_sent_at = $2"),
      ["gift-123", now]
    );
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining("SET reminder_48h_sent_at = $2"),
      ["gift-456", now]
    );
    const selectionQueries = mockClient.query.mock.calls
      .map(([sql]) => sql as string)
      .filter((sql) => sql.includes("SELECT") && sql.includes("FROM gifts g"));
    expect(selectionQueries).toHaveLength(2);
    for (const sql of selectionQueries) {
      expect(sql).toContain("g.status IN ('funded', 'locked', 'unlocked')");
      expect(sql).toContain("g.claim_tx_hash IS NULL");
      expect(sql).toContain("sms_pref.enabled");
      expect(sql).toContain("email_pref.enabled");
    }
    expect(mockClient.query).toHaveBeenCalledWith("COMMIT");
    expect(mockClient.release).toHaveBeenCalled();
  });

  it("does not mark a reminder complete when delivery fails", async () => {
    mockClient.query.mockImplementation((sql: string) => {
      if (sql.includes("reminder_24h_sent_at IS NULL")) {
        return Promise.resolve({ rows: [{ ...dueGift, email: null }] });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    mockSendNotification.mockResolvedValue({ status: "failed" });

    const sent = await processGiftClaimReminders(new Date("2026-12-18T08:00:00.000Z"));

    expect(sent).toBe(0);
    expect(mockClient.query).not.toHaveBeenCalledWith(
      expect.stringContaining("SET reminder_24h_sent_at"),
      expect.anything()
    );
  });

  it("respects disabled channel preferences and does not report unsent reminders", async () => {
    mockClient.query.mockImplementation((sql: string) => {
      if (sql.includes("reminder_24h_sent_at IS NULL")) {
        return Promise.resolve({
          rows: [{ ...dueGift, email: null, sms_enabled: false, email_enabled: false }],
        });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    });

    const sent = await processGiftClaimReminders(new Date("2026-12-18T08:00:00.000Z"));

    expect(sent).toBe(0);
    expect(mockSendNotification).not.toHaveBeenCalled();
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining("SET reminder_24h_sent_at = $2"),
      expect.anything()
    );
  });
});

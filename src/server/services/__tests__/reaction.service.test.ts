import type { Gift } from "@/types";

const mockQuery = jest.fn();
const mockSendGiftReactionNotification = jest.fn();

jest.mock("@/lib/db", () => ({
  __esModule: true,
  default: { query: (...args: unknown[]) => mockQuery(...args) },
}));

jest.mock("@/lib/sms", () => ({
  sendGiftReactionNotification: (...args: unknown[]) => mockSendGiftReactionNotification(...args),
}));

import { createReaction } from "../reaction.service";

const gift = {
  id: "gift-123",
  senderId: "sender-123",
  recipientPhoneHash: "recipient-hash",
  recipientName: "Ada",
  amountNgn: 5000,
  amountUsdc: "3.1250000",
  unlockAt: new Date("2026-01-01T00:00:00Z"),
  status: "claimed",
  createdAt: new Date("2025-12-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
} satisfies Gift;

describe("createReaction", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockSendGiftReactionNotification.mockReset();
    mockQuery
      .mockResolvedValueOnce({ rows: [{ created_at: new Date("2026-01-01T00:00:00Z") }] })
      .mockResolvedValueOnce({ rows: [{ phone: "+2348012345678" }] });
    mockSendGiftReactionNotification.mockResolvedValue(undefined);
  });

  it("upserts the recipient's reaction and notifies the sender", async () => {
    const result = await createReaction(gift, "🎉", "Thank you!");

    expect(mockQuery.mock.calls[0][0]).toContain("ON CONFLICT (gift_id) DO UPDATE");
    expect(mockQuery.mock.calls[0][1]).toEqual(["gift-123", "🎉", "Thank you!"]);
    expect(result).toMatchObject({
      giftId: "gift-123",
      emoji: "🎉",
      message: "Thank you!",
    });

    expect(mockSendGiftReactionNotification).toHaveBeenCalledWith("+2348012345678", "Ada", "🎉");
  });
});

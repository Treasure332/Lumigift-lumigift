/**
 * @jest-environment node
 */

import { NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { readPool } from "@/lib/db";
import { GET } from "../route";

jest.mock("next-auth", () => ({
  getServerSession: jest.fn(),
}));

jest.mock("@/lib/auth", () => ({ authOptions: {} }));

jest.mock("@/lib/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
  readPool: { query: jest.fn() },
}));

const mockGetServerSession = getServerSession as jest.Mock;
const mockReadPool = readPool as unknown as { query: jest.Mock };

function makeRequest() {
  return new NextRequest("http://localhost/api/v1/users/me/stats");
}

describe("GET /api/v1/users/me/stats", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("requires authentication", async () => {
    mockGetServerSession.mockResolvedValue(null);

    const response = await GET(makeRequest());

    expect(response.status).toBe(401);
    expect(mockReadPool.query).not.toHaveBeenCalled();
  });

  it("returns funded gift totals and the account creation date", async () => {
    const memberSince = new Date("2023-02-14T09:30:00.000Z");
    mockGetServerSession.mockResolvedValue({ user: { id: "user-123" } });
    mockReadPool.query.mockResolvedValue({
      rows: [{ giftsSent: 4, totalUsdcGifted: "123.4500000", memberSince }],
    });

    const response = await GET(makeRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: {
        giftsSent: 4,
        totalUsdcGifted: "123.4500000",
        memberSince: memberSince.toISOString(),
      },
    });
    expect(mockReadPool.query).toHaveBeenCalledWith(
      expect.stringContaining("g.status IN ('funded', 'locked', 'unlocked', 'claimed')"),
      ["user-123"]
    );
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });

  it("returns not found when the authenticated account no longer exists", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "deleted-user" } });
    mockReadPool.query.mockResolvedValue({ rows: [] });

    const response = await GET(makeRequest());

    expect(response.status).toBe(404);
  });
});

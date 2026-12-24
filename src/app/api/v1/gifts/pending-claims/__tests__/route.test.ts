/**
 * @jest-environment node
 *
 * GET /api/v1/gifts/pending-claims (issue #634)
 */
import { NextRequest } from "next/server";

const getServerSession = jest.fn();
jest.mock("next-auth", () => ({ getServerSession: (...a: unknown[]) => getServerSession(...a) }));
jest.mock("@/lib/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/logger", () => ({
  requestLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
  getCorrelationId: () => undefined,
}));
jest.mock("@sentry/nextjs", () => ({ withScope: jest.fn(), captureException: jest.fn() }));

const countPendingClaims = jest.fn();
jest.mock("@/server/services/claim-discovery.service", () => ({
  countPendingClaims: (...a: unknown[]) => countPendingClaims(...a),
}));

import { GET } from "../route";

const req = () => new NextRequest("http://localhost/api/v1/gifts/pending-claims");

beforeEach(() => {
  jest.clearAllMocks();
});

describe("GET /api/v1/gifts/pending-claims", () => {
  it("returns 401 without a session and never queries gifts", async () => {
    getServerSession.mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(countPendingClaims).not.toHaveBeenCalled();
  });

  it("counts pending claims for the session's phone", async () => {
    getServerSession.mockResolvedValue({ user: { id: "u1", phone: "+2348011111111" } });
    countPendingClaims.mockResolvedValue(4);
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { count: 4 } });
    expect(countPendingClaims).toHaveBeenCalledWith("+2348011111111");
  });

  it("is private and not cached by shared caches", async () => {
    getServerSession.mockResolvedValue({ user: { id: "u1", phone: "+2348011111111" } });
    countPendingClaims.mockResolvedValue(0);
    const res = await GET(req());
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("returns 0 for a session without a phone", async () => {
    getServerSession.mockResolvedValue({ user: { id: "u1" } });
    const res = await GET(req());
    expect(await res.json()).toEqual({ success: true, data: { count: 0 } });
    expect(countPendingClaims).not.toHaveBeenCalled();
  });
});

/**
 * @jest-environment node
 */

import { NextRequest, NextResponse } from "next/server";

const mockRequireAdmin = jest.fn();
const mockListTemplates = jest.fn();
const mockCreateTemplate = jest.fn();
const mockUpdateTemplate = jest.fn();
const mockArchiveTemplate = jest.fn();

jest.mock("@/server/middleware/admin", () => ({
  requireAdmin: (...args: unknown[]) => mockRequireAdmin(...args),
}));

jest.mock("@/lib/csrf", () => ({
  withCsrf:
    (handler: (req: NextRequest, context?: unknown) => Promise<Response>) =>
    (req: NextRequest, context?: unknown) =>
      handler(req, context),
}));

jest.mock("@/server/services/gift-template.service", () => ({
  listGiftTemplatesForAdmin: (...args: unknown[]) => mockListTemplates(...args),
  createGiftTemplate: (...args: unknown[]) => mockCreateTemplate(...args),
  updateGiftTemplate: (...args: unknown[]) => mockUpdateTemplate(...args),
  archiveGiftTemplate: (...args: unknown[]) => mockArchiveTemplate(...args),
}));

const TEMPLATE = {
  id: "template-id",
  occasionType: "birthday",
  occasion: "Birthday",
  emoji: "🎂",
  suggestedMessage: "Happy Birthday!",
  isArchived: false,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

function request(method: string, url: string, body?: unknown) {
  return new NextRequest(url, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
}

describe("admin gift message templates API", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRequireAdmin.mockResolvedValue({ userId: "admin-id" });
    mockListTemplates.mockResolvedValue([TEMPLATE]);
    mockCreateTemplate.mockResolvedValue(TEMPLATE);
    mockUpdateTemplate.mockResolvedValue(TEMPLATE);
    mockArchiveTemplate.mockResolvedValue({ ...TEMPLATE, isArchived: true });
  });

  it("lists templates including archived records when requested", async () => {
    const { GET } = await import("../route");
    const res = await GET(
      request("GET", "http://localhost/api/v1/admin/gifts/templates?includeArchived=true")
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mockListTemplates).toHaveBeenCalledWith(true);
  });

  it("validates and creates a template", async () => {
    const { POST } = await import("../route");
    const res = await POST(
      request("POST", "http://localhost/api/v1/admin/gifts/templates", {
        occasionType: "birthday",
        occasion: "Birthday",
        emoji: "🎂",
        suggestedMessage: "Happy Birthday!",
      })
    );

    expect(res.status).toBe(201);
    expect(mockCreateTemplate).toHaveBeenCalledWith({
      occasionType: "birthday",
      occasion: "Birthday",
      emoji: "🎂",
      suggestedMessage: "Happy Birthday!",
    });
  });

  it("allows template edits and archives by id", async () => {
    const { PATCH, DELETE } = await import("../[id]/route");
    const context = { params: Promise.resolve({ id: "template-id" }) };
    const patchRes = await PATCH(
      request("PATCH", "http://localhost/api/v1/admin/gifts/templates/template-id", {
        suggestedMessage: "A new message",
      }),
      context
    );
    const deleteRes = await DELETE(
      request("DELETE", "http://localhost/api/v1/admin/gifts/templates/template-id"),
      context
    );

    expect(patchRes.status).toBe(200);
    expect(mockUpdateTemplate).toHaveBeenCalledWith("template-id", {
      suggestedMessage: "A new message",
    });
    expect(deleteRes.status).toBe(200);
    expect(mockArchiveTemplate).toHaveBeenCalledWith("template-id");
  });

  it("returns an admin denial without accessing templates", async () => {
    mockRequireAdmin.mockResolvedValue(
      NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    );
    const { GET } = await import("../route");
    const res = await GET(request("GET", "http://localhost/api/v1/admin/gifts/templates"));

    expect(res.status).toBe(403);
    expect(mockListTemplates).not.toHaveBeenCalled();
  });
});

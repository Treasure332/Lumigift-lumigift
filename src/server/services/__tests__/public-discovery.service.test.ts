import { listPublicDiscoveryItems } from "../public-discovery.service";

const mockReadQuery = jest.fn();

jest.mock("@/lib/db", () => ({
  readPool: { query: (...args: unknown[]) => mockReadQuery(...args) },
}));

describe("listPublicDiscoveryItems", () => {
  beforeEach(() => jest.clearAllMocks());

  it("returns privacy-safe public gifts and open wishlists", async () => {
    mockReadQuery.mockResolvedValue({
      rows: [
        {
          item_type: "gift",
          item_id: "gift-secret-id",
          amount_ngn: "25000",
          unlock_at: new Date("2027-01-01T00:00:00.000Z"),
          theme_id: "birthday",
        },
        {
          item_type: "wishlist",
          item_id: "public-wish-slug",
          amount_ngn: 50000,
          unlock_at: new Date("2027-02-01T00:00:00.000Z"),
          theme_id: null,
        },
      ],
    });

    const result = await listPublicDiscoveryItems({
      minAmount: 1000,
      maxAmount: 100000,
      page: 1,
      pageSize: 2,
    });

    expect(result).toEqual({
      items: [
        {
          type: "gift",
          amountNgn: 25000,
          unlockAt: "2027-01-01T00:00:00.000Z",
          themeId: "birthday",
        },
        {
          type: "wishlist",
          slug: "public-wish-slug",
          targetAmountNgn: 50000,
          unlockAt: "2027-02-01T00:00:00.000Z",
        },
      ],
      nextPage: null,
    });
    const [sql, values] = mockReadQuery.mock.calls[0];
    expect(sql).toContain("g.is_public = TRUE");
    expect(sql).not.toMatch(/recipient_name|recipient_phone|sender_id|w\.title/i);
    expect(values).toEqual([1000, 100000, null, 3, 0]);
  });

  it("passes the selected occasion into the public gift filter", async () => {
    mockReadQuery.mockResolvedValue({ rows: [] });

    await listPublicDiscoveryItems({
      minAmount: 0,
      maxAmount: 5000000,
      occasion: "birthday",
      page: 1,
      pageSize: 20,
    });

    expect(mockReadQuery.mock.calls[0][1][2]).toBe("birthday");
  });

  it("returns a next page only when an extra result is available", async () => {
    mockReadQuery.mockResolvedValue({
      rows: Array.from({ length: 3 }, (_, index) => ({
        item_type: "gift",
        item_id: `internal-${index}`,
        amount_ngn: 1000,
        unlock_at: new Date("2027-01-01T00:00:00.000Z"),
        theme_id: null,
      })),
    });

    const result = await listPublicDiscoveryItems({
      minAmount: 0,
      maxAmount: 5000000,
      page: 2,
      pageSize: 2,
    });

    expect(result.items).toHaveLength(2);
    expect(result.nextPage).toBe(3);
    expect(JSON.stringify(result)).not.toContain("internal-");
  });
});

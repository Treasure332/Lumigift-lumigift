import React from "react";
import { render, screen, within } from "@testing-library/react";
import ProfilePage from "../page";

jest.mock("@/hooks/useAuthGuard", () => ({
  useAuthGuard: () => ({ status: "authenticated" }),
}));

jest.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) =>
    queryKey[2] === "stats"
      ? {
          data: {
            giftsSent: 3,
            totalUsdcGifted: "12.5000000",
            memberSince: "2023-02-14T09:30:00.000Z",
          },
          status: "success",
          error: null,
          refetch: jest.fn(),
        }
      : {
          data: { user: { id: "user-123", phone: "+2348012345678" }, notificationPreferences: [] },
          status: "success",
          error: null,
          refetch: jest.fn(),
        },
  useMutation: () => ({ mutate: jest.fn() }),
  useQueryClient: () => ({
    cancelQueries: jest.fn(),
    getQueryData: jest.fn(),
    setQueryData: jest.fn(),
    invalidateQueries: jest.fn(),
  }),
}));

describe("Profile giving stats", () => {
  it("renders labeled stats as a definition list", () => {
    const { container } = render(<ProfilePage />);
    const section = screen.getByRole("region", { name: "Your giving stats" });
    const list = section.querySelector("dl");

    expect(list).not.toBeNull();
    expect(within(section).getByText("Gifts sent").tagName).toBe("DT");
    expect(within(section).getByText("Total USDC gifted").tagName).toBe("DT");
    expect(within(section).getByText("Member since").tagName).toBe("DT");
    expect(within(section).getByText("3").tagName).toBe("DD");
    expect(within(section).getByText("12.50 USDC").tagName).toBe("DD");
    expect(container.querySelector('time[datetime="2023-02-14T09:30:00.000Z"]')).not.toBeNull();
  });
});

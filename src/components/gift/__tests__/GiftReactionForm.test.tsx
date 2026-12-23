import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GiftReactionForm } from "../GiftReactionForm";

const mockCsrfFetch = jest.fn();

jest.mock("@/hooks/useCsrf", () => ({
  useCsrf: () => ({ csrfFetch: mockCsrfFetch }),
}));

describe("GiftReactionForm", () => {
  beforeEach(() => {
    mockCsrfFetch.mockReset();
    mockCsrfFetch.mockResolvedValue({
      json: async () => ({
        success: true,
        data: { emoji: "🎉", createdAt: new Date().toISOString() },
      }),
    });
  });

  it("posts immediately when the recipient selects an emoji", async () => {
    render(<GiftReactionForm giftId="gift-123" />);

    fireEvent.click(screen.getByRole("button", { name: "🎉" }));

    await waitFor(() => {
      expect(mockCsrfFetch).toHaveBeenCalledWith(
        "/api/v1/gifts/gift-123/reaction",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ emoji: "🎉" }),
        })
      );
    });
    expect(await screen.findByText(/you reacted/i)).toBeInTheDocument();
  });

  it("allows changing an existing reaction and preserves its note", async () => {
    render(
      <GiftReactionForm
        giftId="gift-123"
        existing={{ emoji: "❤️", message: "Thanks!", createdAt: new Date() }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "🎉" }));

    await waitFor(() => {
      expect(mockCsrfFetch).toHaveBeenCalledWith(
        "/api/v1/gifts/gift-123/reaction",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ emoji: "🎉", message: "Thanks!" }),
        })
      );
    });
  });
});

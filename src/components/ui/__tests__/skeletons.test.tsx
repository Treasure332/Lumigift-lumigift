/**
 * Skeleton loading states (issue #636): every data-fetching page has a
 * placeholder that announces loading to assistive tech, hides the decorative
 * blocks, reserves explicit dimensions (CLS) and relies on theme tokens only.
 */
import { render, screen } from "@testing-library/react";
import { readFileSync } from "fs";
import { join } from "path";
import { Skeleton } from "@/components/ui/Skeleton";
import { GiftDetailSkeleton } from "@/components/gift/GiftDetailSkeleton";
import { ClaimTokenSkeleton } from "@/components/gift/ClaimTokenSkeleton";
import { NotificationListSkeleton } from "@/components/notifications/NotificationListSkeleton";
import {
  AnalyticsSkeleton,
  DashboardPageSkeleton,
} from "@/app/dashboard/DashboardSkeletons";

describe("Skeleton primitive", () => {
  it("is decorative and applies explicit dimensions", () => {
    render(<Skeleton width={120} height={20} radius={6} />);
    const el = screen.getByTestId("skeleton");
    expect(el).toHaveAttribute("aria-hidden", "true");
    expect(el).toHaveStyle({ width: "120px", height: "20px", borderRadius: "6px" });
  });

  it("defaults to full width", () => {
    render(<Skeleton height={10} />);
    expect(screen.getByTestId("skeleton")).toHaveStyle({ width: "100%" });
  });
});

describe("GiftDetailSkeleton", () => {
  it("announces loading, is busy and hides the decorative card", () => {
    render(<GiftDetailSkeleton />);
    expect(screen.getByTestId("gift-detail-skeleton")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Loading gift");
    // every placeholder block carries explicit dimensions
    const bones = screen.getAllByTestId("skeleton");
    expect(bones.length).toBeGreaterThanOrEqual(8);
    for (const bone of bones) {
      expect((bone as HTMLElement).style.height).not.toBe("");
    }
  });
});

describe("ClaimTokenSkeleton", () => {
  it("announces that the claim link is being checked", () => {
    render(<ClaimTokenSkeleton />);
    expect(screen.getByTestId("claim-token-skeleton")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Checking your claim link");
  });
});

describe("NotificationListSkeleton", () => {
  it("renders the requested number of rows with the page's own classes", () => {
    const { container } = render(
      <NotificationListSkeleton count={3} listClassName="list-x" itemClassName="item-x" />
    );
    expect(screen.getAllByTestId("notification-skeleton")).toHaveLength(3);
    expect(container.querySelector("ul")).toHaveClass("list-x");
    for (const row of screen.getAllByTestId("notification-skeleton")) {
      expect(row).toHaveClass("item-x");
      expect(row).toHaveAttribute("aria-hidden", "true");
    }
    expect(container.querySelector("ul")).toHaveAttribute("aria-busy", "true");
  });

  it("defaults to five rows", () => {
    render(<NotificationListSkeleton />);
    expect(screen.getAllByTestId("notification-skeleton")).toHaveLength(5);
  });
});

describe("Dashboard skeletons", () => {
  it("AnalyticsSkeleton shows four metric placeholders and announces loading", () => {
    render(<AnalyticsSkeleton />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading gift analytics");
    expect(screen.getAllByTestId("skeleton")).toHaveLength(8); // 4 metrics × (label + value)
  });

  it("DashboardPageSkeleton keeps the title and renders analytics, filters and cards", () => {
    render(<DashboardPageSkeleton />);
    expect(screen.getByRole("heading", { level: 1, name: "Your Gifts" })).toBeInTheDocument();
    expect(screen.getByTestId("analytics-skeleton")).toBeInTheDocument();
    expect(screen.getByTestId("filter-bar-skeleton")).toBeInTheDocument();
    expect(screen.getAllByTestId("gift-card-skeleton")).toHaveLength(6);
  });
});

describe("theme awareness", () => {
  const read = (rel: string) => readFileSync(join(__dirname, "..", "..", "..", rel), "utf8");

  it("Skeleton CSS uses design tokens and respects reduced motion", () => {
    const css = read("components/ui/Skeleton.module.css");
    expect(css).toContain("var(--color-bg-elevated)");
    expect(css).toContain("prefers-reduced-motion");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,6}\b/); // no hard-coded colours
  });

  it("the gift detail loading route no longer hard-codes light-theme colours", () => {
    const tsx = read("app/gifts/[id]/loading.tsx");
    expect(tsx).not.toMatch(/#fff|#f0f0f0/i);
    const css = read("components/gift/GiftDetailSkeleton.module.css");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
  });
});

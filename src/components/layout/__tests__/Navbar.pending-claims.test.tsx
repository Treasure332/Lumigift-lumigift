/**
 * @jest-environment jsdom
 *
 * Navbar pending-claims badge (issue #634).
 */
import React from "react";
import { render, screen, within } from "@testing-library/react";

let mockCount = 0;
jest.mock("@/hooks/usePendingClaims", () => ({ usePendingClaims: () => mockCount }));

jest.mock("next/navigation", () => ({ usePathname: () => "/" }));
jest.mock("next/link", () => {
  const Link = ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  );
  Link.displayName = "Link";
  return Link;
});
jest.mock("@/components/ui/ThemeToggle", () => ({ ThemeToggle: () => null }));
jest.mock("@/components/ui/NotificationBell", () => ({ NotificationBell: () => null }));
jest.mock("@/i18n", () => ({
  SUPPORTED_LOCALES: [{ code: "en", label: "English", nativeLabel: "English" }],
  useTranslation: () => ({
    locale: "en",
    setLocale: jest.fn(),
    t: (key: string, vars?: Record<string, string | number>) => {
      const map: Record<string, string> = {
        "nav.send_gift": "Send a Gift",
        "nav.dashboard": "Dashboard",
        "nav.sign_in": "Sign In",
        "nav.language_selector": "Language",
        "nav.select_language": "Select language",
        "nav.pending_claims": "{count} pending gifts to claim",
      };
      return (map[key] ?? key).replace(/\{(\w+)\}/g, (_m, n) => String(vars?.[n] ?? ""));
    },
  }),
}));

import { Navbar } from "@/components/layout/Navbar";

function dashboardLink() {
  return screen.getByRole("menuitem", { name: /Dashboard/ });
}

describe("Navbar pending-claims badge", () => {
  it("is hidden when there are no pending claims", () => {
    mockCount = 0;
    render(<Navbar />);
    expect(screen.queryByTestId("pending-claims-badge")).not.toBeInTheDocument();
    expect(dashboardLink()).toHaveAccessibleName("Dashboard");
  });

  it("shows the count on the Dashboard link only", () => {
    mockCount = 3;
    render(<Navbar />);
    const badge = screen.getByTestId("pending-claims-badge");
    expect(dashboardLink()).toContainElement(badge);
    expect(badge).toHaveTextContent("3");
    // the Send link has no badge
    expect(within(screen.getByRole("menuitem", { name: /Send a Gift/ })).queryByTestId("pending-claims-badge")).toBeNull();
  });

  it("exposes screen-reader text and hides the visual number from assistive tech", () => {
    mockCount = 3;
    render(<Navbar />);
    const badge = screen.getByTestId("pending-claims-badge");
    const srText = within(badge).getByText("3 pending gifts to claim");
    expect(srText).toHaveClass("sr-only");
    expect(badge.querySelector('[aria-hidden="true"]')).toHaveTextContent("3");
    expect(dashboardLink()).toHaveAccessibleName("Dashboard 3 pending gifts to claim");
  });

  it("caps very large counts at 99+", () => {
    mockCount = 250;
    render(<Navbar />);
    expect(screen.getByTestId("pending-claims-badge").querySelector('[aria-hidden="true"]')).toHaveTextContent("99+");
  });
});

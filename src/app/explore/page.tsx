/**
 * Public gift explore page (Issue #702).
 *
 * Shows a grid of public gift cards opted in by their senders.
 * No PII (phone, email, name, amount) is displayed.
 * Pagination uses infinite scroll via the ExploreGrid client component.
 */

import { Suspense } from "react";
import { ExploreGrid } from "./ExploreGrid";

export const metadata = {
  title: "Explore Gifts — Lumigift",
  description: "Discover gift moments shared by the Lumigift community.",
};

export default function ExplorePage() {
  return (
    <main style={{ maxWidth: 960, margin: "0 auto", padding: "2rem clamp(1rem, 4vw, 2rem)" }}>
      <h1 style={{ fontSize: "1.75rem", fontWeight: 700, marginBottom: "0.5rem" }}>
        🌍 Explore Gifts
      </h1>
      <p
        style={{
          color: "var(--color-text-secondary, #c0c0d0)",
          marginBottom: "2rem",
          fontSize: "0.9375rem",
        }}
      >
        A glimpse at gift moments shared by the community. Amounts and identities are always
        private.
      </p>
      <Suspense fallback={<p style={{ color: "#9898b0" }}>Loading gifts…</p>}>
        <ExploreGrid />
      </Suspense>
    </main>
  );
}

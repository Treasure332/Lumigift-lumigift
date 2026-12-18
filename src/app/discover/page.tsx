import type { Metadata } from "next";
import PublicDiscoveryList from "@/components/gift/PublicDiscoveryList";

export const metadata: Metadata = {
  title: "Discover gifts and wishlists",
  description: "Explore public Lumigift gifts and wishlists.",
};

export default function DiscoverPage() {
  return (
    <section className="mx-auto w-full max-w-6xl px-4 py-10">
      <header className="mb-8">
        <p className="text-sm font-semibold uppercase tracking-wide text-indigo-600">Explore</p>
        <h1 className="mt-2 text-3xl font-bold text-gray-950">Discover gifts and wishlists</h1>
        <p className="mt-2 max-w-2xl text-gray-600">
          Browse gifts shared publicly by their senders and open wishlists. Recipient names, contact
          details, and personal gift messages are never shown here.
        </p>
      </header>
      <PublicDiscoveryList />
    </section>
  );
}

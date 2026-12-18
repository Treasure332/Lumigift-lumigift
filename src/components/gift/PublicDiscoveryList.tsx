"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { GIFT_THEMES } from "@/lib/giftThemes";
import type { ApiResponse, PublicDiscoveryItem } from "@/types";
import { VirtualGiftList } from "./VirtualGiftList";

interface PublicDiscoveryPage {
  items: PublicDiscoveryItem[];
  nextPage: number | null;
}

interface DiscoveryFilters {
  minAmount?: number;
  maxAmount?: number;
  occasion?: string;
}

async function fetchDiscoverPage(
  page: number,
  filters: DiscoveryFilters
): Promise<PublicDiscoveryPage> {
  const search = new URLSearchParams({ page: String(page) });
  if (filters.minAmount !== undefined) search.set("minAmount", String(filters.minAmount));
  if (filters.maxAmount !== undefined) search.set("maxAmount", String(filters.maxAmount));
  if (filters.occasion) search.set("occasion", filters.occasion);

  const response = await fetch(`/api/v1/gifts/discover?${search.toString()}`);
  const payload = (await response.json()) as ApiResponse<PublicDiscoveryPage>;
  if (!response.ok || !payload.success) {
    throw new Error(payload.success ? "Could not load discoveries." : payload.error);
  }
  return payload.data;
}

export default function PublicDiscoveryList() {
  const [minAmountInput, setMinAmountInput] = useState("");
  const [maxAmountInput, setMaxAmountInput] = useState("");
  const [occasionInput, setOccasionInput] = useState("");
  const [filters, setFilters] = useState<DiscoveryFilters>({});
  const [filterError, setFilterError] = useState<string | null>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  const query = useInfiniteQuery({
    queryKey: ["public-discover", filters],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => fetchDiscoverPage(pageParam, filters),
    getNextPageParam: (lastPage) => lastPage.nextPage ?? undefined,
    staleTime: 30_000,
  });

  const fetchNextPage = query.fetchNextPage;
  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, query.hasNextPage, query.isFetchingNextPage]);

  useEffect(() => {
    const node = loadMoreRef.current;
    if (
      !node ||
      typeof IntersectionObserver === "undefined" ||
      !query.hasNextPage ||
      query.isFetchingNextPage
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) loadMore();
      },
      { rootMargin: "400px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [loadMore, query.hasNextPage, query.isFetchingNextPage]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const minAmount = minAmountInput === "" ? undefined : Number(minAmountInput);
    const maxAmount = maxAmountInput === "" ? undefined : Number(maxAmountInput);
    if (
      (minAmount !== undefined && (!Number.isInteger(minAmount) || minAmount < 0)) ||
      (maxAmount !== undefined && (!Number.isInteger(maxAmount) || maxAmount < 0))
    ) {
      setFilterError("Enter whole amounts of zero or more.");
      return;
    }
    if (minAmount !== undefined && maxAmount !== undefined && minAmount > maxAmount) {
      setFilterError("Minimum amount must not exceed maximum amount.");
      return;
    }
    setFilterError(null);
    setFilters({
      minAmount,
      maxAmount,
      occasion: occasionInput || undefined,
    });
  }

  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const errorMessage =
    query.error instanceof Error ? query.error.message : "Could not load public gifts.";

  return (
    <div className="space-y-6">
      <form
        onSubmit={applyFilters}
        className="grid gap-4 rounded-xl border border-gray-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Filter public gifts and wishlists"
      >
        <label className="flex flex-col gap-1 text-sm font-medium text-gray-800">
          Occasion
          <select
            value={occasionInput}
            onChange={(event) => setOccasionInput(event.target.value)}
            className="rounded-md border border-gray-300 bg-white px-3 py-2"
          >
            <option value="">All occasions</option>
            {GIFT_THEMES.map((theme) => (
              <option key={theme.id} value={theme.id}>
                {theme.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-gray-800">
          Minimum amount (₦)
          <input
            type="number"
            min="0"
            max="5000000"
            step="1"
            value={minAmountInput}
            onChange={(event) => setMinAmountInput(event.target.value)}
            className="rounded-md border border-gray-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-gray-800">
          Maximum amount (₦)
          <input
            type="number"
            min="0"
            max="5000000"
            step="1"
            value={maxAmountInput}
            onChange={(event) => setMaxAmountInput(event.target.value)}
            className="rounded-md border border-gray-300 px-3 py-2"
          />
        </label>
        <div className="flex items-end">
          <button
            type="submit"
            className="w-full rounded-md bg-indigo-700 px-4 py-2 font-semibold text-white hover:bg-indigo-800"
          >
            Apply filters
          </button>
        </div>
        {filterError ? (
          <p role="alert" className="text-sm text-red-700 sm:col-span-2 lg:col-span-4">
            {filterError}
          </p>
        ) : null}
      </form>

      {query.isError ? (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-800">
          <p>{errorMessage}</p>
          <button
            type="button"
            className="mt-2 font-semibold underline"
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        </div>
      ) : null}

      {query.isPending ? (
        <p role="status" className="py-10 text-center text-gray-600">
          Loading public gifts and wishlists…
        </p>
      ) : items.length > 0 ? (
        <VirtualGiftList publicItems={items} perspective="public" />
      ) : !query.isError ? (
        <p className="rounded-xl border border-gray-200 bg-white px-4 py-12 text-center text-gray-600">
          No public gifts or open wishlists match these filters.
        </p>
      ) : null}

      {query.hasNextPage ? (
        <div ref={loadMoreRef} className="py-3 text-center">
          <button
            type="button"
            onClick={loadMore}
            disabled={query.isFetchingNextPage}
            className="rounded-md border border-gray-300 bg-white px-4 py-2 font-semibold text-gray-800 disabled:opacity-60"
          >
            {query.isFetchingNextPage ? "Loading more…" : "Load more"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

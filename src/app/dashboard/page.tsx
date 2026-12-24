"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { VirtualGiftList } from "@/components/gift/VirtualGiftList";
import { GiftCardSkeleton } from "@/components/gift/GiftCardSkeleton";
import { OfflineBanner } from "@/components/ui/OfflineBanner";
import { InstallPrompt } from "@/components/pwa/InstallPrompt";
import { useInstallPrompt } from "@/contexts/InstallPromptContext";
import styles from "./page.module.css";
import type { ApiResponse } from "@/types";
import type { GiftAnalytics, GiftPage } from "@/server/services/gift.service";
import { formatNGN } from "@/lib/currency";

const PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 300;
const SCROLL_STORAGE_KEY = "dashboard:gift-list-scroll";
const DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
});

const STATUS_FILTERS = [
  { value: "", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "funded", label: "Funded" },
  { value: "claimed", label: "Claimed" },
  { value: "cancelled", label: "Cancelled" },
] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number]["value"];

function normalizeStatus(value: string | null): StatusFilter {
  const match = STATUS_FILTERS.find((option) => option.value === value);
  return match ? match.value : "";
}

async function fetchGiftsCursor(
  cursor: string | null,
  pageSize: number,
  search: string,
  status: StatusFilter,
): Promise<GiftPage> {
  const params = new URLSearchParams({ pageSize: String(pageSize) });
  if (cursor) params.set("cursor", cursor);
  if (search) {
    params.set("search", search);
    params.set("q", search);
  }
  if (status) params.set("status", status);
  const res = await fetch(`/api/v1/gifts?${params.toString()}`);
  const json: ApiResponse<GiftPage> = await res.json();
  if (!json.success) throw new Error(json.error);
  return json.data;
}

async function fetchGiftAnalytics(): Promise<GiftAnalytics> {
  const res = await fetch("/api/v1/gifts/analytics");
  const json: ApiResponse<GiftAnalytics> = await res.json();
  if (!json.success) throw new Error(json.error);
  return json.data;
}

function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) return "Not yet available";
  const hours = Math.round(milliseconds / (60 * 60 * 1000));
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

function formatDate(value: Date | string): string {
  return DATE_FORMATTER.format(new Date(value));
}

function statusLabel(status: GiftAnalytics["gifts"][number]["status"]): string {
  if (status === "claimed") return "Claimed";
  if (status === "expired") return "Expired";
  if (status === "unlocked") return "Ready to claim";
  if (status === "funded" || status === "locked") return "Awaiting unlock";
  return status;
}

export default function DashboardPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { canInstall, isDismissed, markEngaged } = useInstallPrompt();

  const urlSearch = searchParams.get("search") ?? "";
  const urlStatus = normalizeStatus(searchParams.get("status"));

  // Local search input state, debounced before it hits the URL/query.
  const [searchInput, setSearchInput] = useState(urlSearch);
  const [search, setSearch] = useState(urlSearch);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(urlStatus);

  const hasActiveFilters = search.length > 0 || statusFilter !== "";

  // Keep local state in sync when the URL changes (back/forward, shared links).
  const lastUrlRef = useRef({ search: urlSearch, status: urlStatus });
  useEffect(() => {
    const last = lastUrlRef.current;
    if (last.search === urlSearch && last.status === urlStatus) return;
    lastUrlRef.current = { search: urlSearch, status: urlStatus };
    setSearchInput(urlSearch);
    setSearch(urlSearch);
    setStatusFilter(urlStatus);
  }, [urlSearch, urlStatus]);

  // Debounce the search input (300ms) before applying it.
  useEffect(() => {
    if (searchInput === search) return;
    const timer = setTimeout(() => {
      setSearch(searchInput);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, search]);

  // Reflect filter state in the URL (shareable/bookmarkable).
  useEffect(() => {
    const params = new URLSearchParams(searchParams.toString());
    if (search) params.set("search", search);
    else params.delete("search");
    if (statusFilter) params.set("status", statusFilter);
    else params.delete("status");

    const next = params.toString();
    const current = searchParams.toString();
    if (next === current) return;

    lastUrlRef.current = { search, status: statusFilter };
    router.replace(next ? `${pathname}?${next}` : pathname, { scroll: false });
  }, [search, statusFilter, pathname, router, searchParams]);

  function handleStatusChange(value: StatusFilter) {
    setStatusFilter(value);
  }

  function clearFilters() {
    setSearchInput("");
    setSearch("");
    setStatusFilter("");
  }

  const {
    data,
    status,
    isFetching,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    isStale,
    refetch,
  } = useInfiniteQuery({
    queryKey: ["gifts", "cursor", search, statusFilter],
    queryFn: ({ pageParam }) => fetchGiftsCursor(pageParam, PAGE_SIZE, search, statusFilter),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const {
    data: analytics,
    status: analyticsStatus,
    refetch: refetchAnalytics,
  } = useQuery({
    queryKey: ["gift-analytics"],
    queryFn: fetchGiftAnalytics,
    refetchInterval: 30_000,
  });

  // Issue #644: the install banner is only surfaced once the user has sent or
  // claimed at least one gift. Engagement is derived from analytics data and
  // persisted by the install prompt context.
  const hasSentOrClaimedGift = Boolean(
    analytics && (analytics.totalGiftsSent > 0 || analytics.claimedGiftCount > 0),
  );

  useEffect(() => {
    if (hasSentOrClaimedGift) markEngaged();
  }, [hasSentOrClaimedGift, markEngaged]);

  const showInstallBanner = hasSentOrClaimedGift && canInstall && !isDismissed;

  const canGoNext = Boolean(data?.nextCursor) && !isFetching;
  const canGoPrev = stackIndex > 0 && !isFetching;

  // Persisted scroll offset so navigating away and back restores the position.
  const scrollRestoredRef = useRef(false);
  useEffect(() => {
    if (scrollRestoredRef.current || status !== "success") return;
    scrollRestoredRef.current = true;
    let saved: number | null = null;
    try {
      const raw = window.sessionStorage.getItem(SCROLL_STORAGE_KEY);
      if (raw !== null) saved = Number(raw);
    } catch {
      saved = null;
    }
    if (saved && Number.isFinite(saved) && saved > 0) {
      window.requestAnimationFrame(() => window.scrollTo({ top: saved, behavior: "auto" }));
    }
  }, [status]);

  useEffect(() => {
    let frame = 0;
    function handleScroll() {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        try {
          window.sessionStorage.setItem(SCROLL_STORAGE_KEY, String(window.scrollY));
        } catch {
          // Storage unavailable — scroll restoration is best-effort.
        }
      });
    }
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  const loadMore = useCallback(() => {
    if (!hasNextPage || isFetchingNextPage) return;
    void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // ── Loading (initial fetch) ──────────────────────────────────────────────
  if (status === "pending") {
    return (
      <div className={styles.page}>
        <div className="container">
          <OfflineBanner />
          <h1 className={styles.title}>Your Gifts</h1>
          {/* Issue #279, #465: aria-busy + aria-label on skeleton wrapper; count matches PAGE_SIZE to prevent layout shift */}
          <div
            className={styles.grid}
            aria-live="polite"
            aria-busy="true"
            aria-label="Loading gifts"
          >
            <GiftCardSkeleton count={PAGE_SIZE} />
          </div>
        </div>
      </div>
    );
  }

  // ── Error / failed fetch ─────────────────────────────────────────────────
  if (status === "error") {
    return (
      <div className={styles.page}>
        <div className="container">
          <OfflineBanner />
          <h1 className={styles.title}>Your Gifts</h1>
          <div className={styles.errorState} role="alert">
            <p className={styles.errorMessage}>Failed to load your gifts. Please try again.</p>
            <button
              className="btn btn--secondary"
              onClick={() => refetch()}
              aria-label="Retry loading gifts"
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <div className="container">
        <OfflineBanner />
        <h1 className={styles.title}>Your Gifts</h1>

        {showInstallBanner && <InstallPrompt />}

        <section className={styles.analytics} aria-labelledby="analytics-title">
          <div className={styles.analyticsHeader}>
            <h2 id="analytics-title" className={styles.analyticsTitle}>
              Gift analytics
            </h2>
            <span className={styles.refreshNote}>Updates every 30 seconds</span>
          </div>

          {analyticsStatus === "pending" ? (
            <p className={styles.analyticsMessage} role="status" aria-busy="true">
              Loading gift analytics…
            </p>
          ) : analyticsStatus === "error" ? (
            <div className={styles.analyticsError} role="alert">
              <p>Gift analytics could not be loaded.</p>
              <button className="btn btn--secondary" onClick={() => refetchAnalytics()}>
                Retry
              </button>
            </div>
          ) : analytics ? (
            <>
              <div className={styles.metrics}>
                <div className={styles.metric}>
                  <span className={styles.metricLabel}>Gifts sent</span>
                  <strong className={styles.metricValue}>{analytics.totalGiftsSent}</strong>
                </div>
                <div className={styles.metric}>
                  <span className={styles.metricLabel}>Total value</span>
                  <strong className={styles.metricValue}>
                    {formatNGN(analytics.totalValueNgn)}
                  </strong>
                </div>
                <div className={styles.metric}>
                  <span className={styles.metricLabel}>Claim rate</span>
                  <strong className={styles.metricValue}>{Math.round(analytics.claimRate)}%</strong>
                </div>
                <div className={styles.metric}>
                  <span className={styles.metricLabel}>Avg. time to claim</span>
                  <strong className={styles.metricValue}>
                    {formatDuration(analytics.averageTimeToClaimMs)}
                  </strong>
                </div>
              </div>

              <div className={styles.claimChart}>
                <div className={styles.chartHeading}>
                  <h3>Claimed gifts</h3>
                  <span>
                    {analytics.claimedGiftCount} of {analytics.totalGiftsSent}
                  </span>
                </div>
                <div
                  className={styles.chartTrack}
                  role="img"
                  aria-label={`${analytics.claimedGiftCount} of ${analytics.totalGiftsSent} gifts claimed`}
                >
                  <span
                    className={styles.chartClaimed}
                    style={{ width: `${analytics.claimRate}%` }}
                  />
                </div>
              </div>

              <div className={styles.analyticsListSection}>
                <h3 className={styles.listTitle}>Gift activity</h3>
                {analytics.gifts.length === 0 ? (
                  <p className={styles.analyticsMessage}>Sent gift activity will appear here.</p>
                ) : (
                  <div className={styles.analyticsList}>
                    {analytics.gifts.map((gift) => (
                      <article className={styles.analyticsRow} key={gift.id}>
                        <div className={styles.giftAmount}>
                          <strong>{formatNGN(gift.amountNgn)}</strong>
                          <span>{statusLabel(gift.status)}</span>
                        </div>
                        <div className={styles.giftDate}>
                          <span>Sent</span>
                          <time dateTime={new Date(gift.sentAt).toISOString()}>
                            {formatDate(gift.sentAt)}
                          </time>
                        </div>
                        <div className={styles.giftDate}>
                          <span>Unlocks</span>
                          <time dateTime={new Date(gift.unlockAt).toISOString()}>
                            {formatDate(gift.unlockAt)}
                          </time>
                        </div>
                        <div className={styles.giftDate}>
                          <span>Claimed</span>
                          {gift.claimedAt ? (
                            <time dateTime={new Date(gift.claimedAt).toISOString()}>
                              {formatDate(gift.claimedAt)}
                            </time>
                          ) : (
                            <span className={styles.pendingDate}>Pending</span>
                          )}
                        </div>
                        <div className={styles.giftDate}>
                          <a
                            href={`/api/v1/gifts/${gift.id}/receipt`}
                            download={`lumigift-receipt-${gift.id}.pdf`}
                            className="btn btn--secondary"
                            aria-label={`Download PDF receipt for gift ${gift.id}`}
                          >
                            Download receipt
                          </a>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </section>

        {/* Stale/background-revalidation banner */}
        {isStale && isFetching && (
          <p className={styles.staleBanner} aria-live="polite" aria-atomic="true">
            Refreshing…
          </p>
        )}

        <div className={styles.filters} role="search" aria-label="Filter gifts">
          <div className={styles.searchField}>
            <label htmlFor="gift-search" className={styles.filterLabel}>
              Search gifts
            </label>
            <input
              id="gift-search"
              type="search"
              className={styles.searchInput}
              placeholder="Search by recipient, message, or amount…"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              aria-label="Search gifts"
            />
          </div>

          <div className={styles.statusField}>
            <label htmlFor="gift-status" className={styles.filterLabel}>
              Status
            </label>
            <select
              id="gift-status"
              className={styles.statusSelect}
              value={statusFilter}
              onChange={(event) => handleStatusChange(event.target.value as StatusFilter)}
              aria-label="Filter gifts by status"
            >
              {STATUS_FILTERS.map((option) => (
                <option key={option.value || "all"} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              className="btn btn--secondary"
              onClick={clearFilters}
              aria-label="Clear gift filters"
            >
              Clear filters
            </button>
          )}
        </div>

        {gifts.length === 0 ? (
          // ── Empty state ───────────────────────────────────────────────────
          <div className={styles.empty} role="status" aria-label="No gifts found">
            <div className={styles.emptyIconWrapper} aria-hidden="true">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="40"
                height="40"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="8" width="18" height="4" rx="1" />
                <path d="M12 8v13" />
                <path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
                <path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5" />
              </svg>
            </div>
            {hasActiveFilters ? (
              <>
                <h2 className={styles.emptyTitle}>No matching gifts</h2>
                <p className={styles.emptyDescription}>
                  No gifts match your search or filter. Try adjusting your filters.
                </p>
                <button type="button" className="btn btn--secondary" onClick={clearFilters}>
                  Clear filters
                </button>
              </>
            ) : (
              <>
                <h2 className={styles.emptyTitle}>No gifts yet</h2>
                <p className={styles.emptyDescription}>
                  Brighten someone&apos;s day by sending a surprise cash gift!
                </p>
                <Link href="/send" className="btn btn--primary">
                  Send your first gift!
                </Link>
              </>
            )}
          </div>
        ) : (
          <>
            <p className={styles.count}>
              Page {pageNumber} · {total} gift{total !== 1 ? "s" : ""} total
            </p>

            <VirtualGiftList
              gifts={gifts}
              perspective="sender"
              hasNextPage={Boolean(hasNextPage)}
              isFetchingNextPage={isFetchingNextPage}
              onLoadMore={loadMore}
            />

            {isFetchingNextPage && (
              <div className={styles.grid} aria-live="polite" aria-busy="true">
                <GiftCardSkeleton count={PAGE_SIZE} />
              </div>
            )}

            <nav className={styles.pagination} aria-label="Gift history pagination">
              <span aria-live="polite" aria-atomic="true">
                Showing {gifts.length} of {total} gift{total !== 1 ? "s" : ""}
              </span>

              <button
                className="btn btn--secondary"
                onClick={loadMore}
                disabled={!nextCursor || isFetchingNextPage}
                aria-label={nextCursor ? "Load more gifts" : "No more gifts"}
                aria-disabled={!nextCursor || isFetchingNextPage}
              >
                {isFetchingNextPage ? "Loading…" : nextCursor ? "Load more" : "All loaded"}
              </button>
            </nav>
          </>
        )}
      </div>
    </div>
  );
}
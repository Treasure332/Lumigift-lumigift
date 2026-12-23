"use client";

/**
 * Infinite-scroll gift explore grid (Issue #702).
 *
 * Fetches pages from /api/v1/explore and appends them as the user scrolls
 * near the bottom of the page, using an IntersectionObserver sentinel.
 */

import { useEffect, useRef, useState, useCallback } from "react";
import type { PublicGiftCard } from "@/server/services/gift.service";
import { formatUnlockDate } from "@/lib/dateFormat";
import styles from "./ExploreGrid.module.css";

interface ExploreApiPage {
  gifts: PublicGiftCard[];
  nextCursor: string | null;
  total: number;
}

export function ExploreGrid() {
  const [cards, setCards] = useState<PublicGiftCard[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  const loadPage = useCallback(
    async (currentCursor: string | null) => {
      if (loading) return;
      setLoading(true);
      setError(null);

      try {
        const url = currentCursor
          ? `/api/v1/explore?cursor=${encodeURIComponent(currentCursor)}&limit=20`
          : `/api/v1/explore?limit=20`;
        const res = await fetch(url, { cache: "no-store" });
        const json = await res.json();

        if (!json.success) throw new Error(json.error ?? "Failed to load gifts");

        const page: ExploreApiPage = json.data;
        setCards((prev) => [...prev, ...page.gifts]);
        setCursor(page.nextCursor);
        setHasMore(page.nextCursor !== null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong");
      } finally {
        setLoading(false);
      }
    },
    [loading]
  );

  // Load the first page on mount
  useEffect(() => {
    loadPage(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Infinite scroll via IntersectionObserver
  useEffect(() => {
    if (!sentinelRef.current || !hasMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && !loading && hasMore) {
          loadPage(cursor);
        }
      },
      { threshold: 0.1 }
    );

    observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  }, [cursor, hasMore, loading, loadPage]);

  if (!loading && cards.length === 0 && !error) {
    return (
      <p className={styles.empty}>No public gifts yet. Be the first to share a gift moment! 🎁</p>
    );
  }

  return (
    <>
      {error && <p className={styles.error}>{error}</p>}

      <div className={styles.grid} aria-label="Public gift cards">
        {cards.map((card) => (
          <article key={card.id} className={styles.card}>
            <div className={styles.cardHeader}>
              <span className={styles.cardEmoji}>🎁</span>
              <span className={styles.unlockDate}>{formatUnlockDate(new Date(card.unlockAt))}</span>
            </div>
            {card.message && (
              <p className={styles.message}>
                &ldquo;{card.message}
                {card.message.length >= 120 ? "…" : ""}&rdquo;
              </p>
            )}
            <p className={styles.meta}>Amount hidden · Identity private</p>
          </article>
        ))}
      </div>

      {/* Sentinel div — the IntersectionObserver triggers the next page load */}
      {hasMore && <div ref={sentinelRef} className={styles.sentinel} aria-hidden="true" />}

      {loading && <p className={styles.loading}>Loading more gifts…</p>}

      {!hasMore && cards.length > 0 && (
        <p className={styles.end}>You&apos;ve seen all public gifts 🎉</p>
      )}
    </>
  );
}

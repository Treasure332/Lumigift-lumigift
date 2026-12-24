"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Gift } from "@/types";
import { GiftCard } from "./GiftCard";
import { PublicDiscoveryCard } from "./PublicDiscoveryCard";
import styles from "./VirtualGiftList.module.css";

/** Mirrors the dashboard grid: `repeat(auto-fill, minmax(min(300px,100%), 1fr))`. */
const MIN_CARD_WIDTH = 280;
const GAP = 24;
const ESTIMATED_ROW_HEIGHT = 220;
const OVERSCAN = 3;
const SCROLL_STORAGE_PREFIX = "virtual-gift-list:scroll:";

interface VirtualGiftListProps {
  gifts: Gift[];
  perspective: "sender" | "recipient";
  /** Stable key used to persist/restore the scroll offset across navigation. */
  scrollKey?: string;
  /** Fixed height of the scroll container; defaults to a viewport-relative height. */
  height?: number | string;
}

function readStoredOffset(key: string | undefined): number {
  if (!key || typeof window === "undefined") return 0;
  try {
    const raw = window.sessionStorage.getItem(SCROLL_STORAGE_PREFIX + key);
    const value = raw ? Number(raw) : 0;
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function writeStoredOffset(key: string | undefined, offset: number) {
  if (!key || typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(SCROLL_STORAGE_PREFIX + key, String(Math.round(offset)));
  } catch {
    // Storage may be unavailable (private mode, quota) — scroll persistence is best-effort.
  }
}

/**
 * Virtualised gift grid (issue #350, #639). Only rows near the viewport are
 * mounted; measured row heights are cached so scrolling back does not shift
 * layout. Column count follows the container width on resize. The scroll
 * offset is persisted per `scrollKey` so navigating away and back restores the
 * previous position, and arrow keys move focus through the virtualised list.
 */
export function VirtualGiftList({
  gifts,
  perspective,
  scrollKey,
  height = "70vh",
}: VirtualGiftListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  const [activeIndex, setActiveIndex] = useState(0);
  const restoredRef = useRef(false);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      setColumns(Math.max(1, Math.floor((el.clientWidth + GAP) / (MIN_CARD_WIDTH + GAP))));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const rowCount = Math.ceil(items.length / columns);

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: OVERSCAN,
    gap: GAP,
  });

  // Row contents change when the column count changes — re-measure.
  useEffect(() => {
    virtualizer.measure();
  }, [columns, virtualizer]);

  // Restore the persisted scroll offset once, after the virtualizer has mounted.
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const offset = readStoredOffset(scrollKey);
    if (offset > 0) {
      virtualizer.scrollToOffset(offset, { align: "start" });
    }
  }, [scrollKey, virtualizer]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el) writeStoredOffset(scrollKey, el.scrollTop);
  }, [scrollKey]);

  // Persist the offset when unmounting (e.g. navigating away from the dashboard).
  useEffect(() => {
    return () => {
      const el = scrollRef.current;
      if (el) writeStoredOffset(scrollKey, el.scrollTop);
    };
  }, [scrollKey]);

  // Keep the active index in range when the list shrinks.
  useEffect(() => {
    setActiveIndex((prev) => (gifts.length === 0 ? 0 : Math.min(prev, gifts.length - 1)));
  }, [gifts.length]);

  const focusGift = useCallback(
    (index: number) => {
      if (gifts.length === 0) return;
      const clamped = Math.max(0, Math.min(index, gifts.length - 1));
      setActiveIndex(clamped);
      const rowIndex = Math.floor(clamped / columns);
      virtualizer.scrollToIndex(rowIndex, { align: "auto" });
      // Wait for the row to mount before moving focus into it.
      requestAnimationFrame(() => {
        const container = scrollRef.current;
        if (!container) return;
        const target = container.querySelector<HTMLElement>(`[data-gift-index="${clamped}"]`);
        target?.focus();
      });
    },
    [columns, gifts.length, virtualizer],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (gifts.length === 0) return;
      let next: number | null = null;
      switch (event.key) {
        case "ArrowRight":
          next = activeIndex + 1;
          break;
        case "ArrowLeft":
          next = activeIndex - 1;
          break;
        case "ArrowDown":
          next = activeIndex + columns;
          break;
        case "ArrowUp":
          next = activeIndex - columns;
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = gifts.length - 1;
          break;
        default:
          return;
      }
      event.preventDefault();
      focusGift(next);
    },
    [activeIndex, columns, focusGift, gifts.length],
  );

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      onKeyDown={handleKeyDown}
      tabIndex={-1}
      className={styles.scrollContainer}
      style={{ height }}
    >
      <div
        role="list"
        aria-label={`${gifts.length} gift${gifts.length !== 1 ? "s" : ""}`}
        className={styles.list}
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className={styles.row}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              transform: `translateY(${row.start}px)`,
            }}
          >
            {gifts.slice(row.index * columns, row.index * columns + columns).map((gift, i) => {
              const giftIndex = row.index * columns + i;
              return (
                <div
                  key={gift.id}
                  role="listitem"
                  aria-setsize={gifts.length}
                  aria-posinset={giftIndex + 1}
                >
                  <div
                    data-gift-index={giftIndex}
                    tabIndex={giftIndex === activeIndex ? 0 : -1}
                    onFocus={() => setActiveIndex(giftIndex)}
                    className={styles.focusTarget}
                  >
                    <GiftCard gift={gift} perspective={perspective} />
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import type { Gift, PublicDiscoveryItem } from "@/types";
import { GiftCard } from "./GiftCard";
import { PublicDiscoveryCard } from "./PublicDiscoveryCard";
import styles from "./VirtualGiftList.module.css";

/** Mirrors the dashboard grid: `repeat(auto-fill, minmax(min(300px,100%), 1fr))`. */
const MIN_CARD_WIDTH = 280;
const GAP = 24;
const ESTIMATED_ROW_HEIGHT = 220;

type VirtualGiftListProps =
  | {
      gifts: Gift[];
      perspective: "sender" | "recipient";
    }
  | {
      publicItems: PublicDiscoveryItem[];
      perspective: "public";
    };

/**
 * Window-virtualised gift grid. Public discovery items use privacy-safe cards;
 * dashboard lists keep their existing sender/recipient cards.
 */
export function VirtualGiftList(props: VirtualGiftListProps) {
  const { perspective } = props;
  const items = perspective === "public" ? props.publicItems : props.gifts;
  const listRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  const [scrollMargin, setScrollMargin] = useState(0);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const update = () => {
      setColumns(Math.max(1, Math.floor((el.clientWidth + GAP) / (MIN_CARD_WIDTH + GAP))));
      setScrollMargin(el.getBoundingClientRect().top + window.scrollY);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const rowCount = Math.ceil(items.length / columns);

  const virtualizer = useWindowVirtualizer({
    count: rowCount,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: 3,
    gap: GAP,
    scrollMargin,
  });

  // Row contents change when the column count changes — re-measure.
  useEffect(() => {
    virtualizer.measure();
  }, [columns, virtualizer]);

  return (
    <div
      ref={listRef}
      role="list"
      aria-label={
        perspective === "public"
          ? `${items.length} public discovery item${items.length !== 1 ? "s" : ""}`
          : `${items.length} gift${items.length !== 1 ? "s" : ""}`
      }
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
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            transform: `translateY(${row.start - virtualizer.options.scrollMargin}px)`,
          }}
        >
          {perspective === "public"
            ? props.publicItems
                .slice(row.index * columns, row.index * columns + columns)
                .map((item, i) => (
                  <div
                    key={`${item.type}-${item.type === "gift" ? row.index * columns + i : item.slug}`}
                    role="listitem"
                    aria-setsize={items.length}
                    aria-posinset={row.index * columns + i + 1}
                  >
                    <PublicDiscoveryCard item={item} />
                  </div>
                ))
            : props.gifts
                .slice(row.index * columns, row.index * columns + columns)
                .map((gift, i) => (
                  <div
                    key={gift.id}
                    role="listitem"
                    aria-setsize={items.length}
                    aria-posinset={row.index * columns + i + 1}
                  >
                    <GiftCard gift={gift} perspective={perspective} />
                  </div>
                ))}
        </div>
      ))}
    </div>
  );
}

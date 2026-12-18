"use client";

import Link from "next/link";
import { formatNGN } from "@/lib/currency";
import { formatUnlockDate } from "@/lib/dateFormat";
import { GIFT_THEMES } from "@/lib/giftThemes";
import type { PublicDiscoveryItem } from "@/types";
import styles from "./PublicDiscoveryCard.module.css";

export function PublicDiscoveryCard({ item }: { item: PublicDiscoveryItem }) {
  const isGift = item.type === "gift";
  const href = isGift ? "/send" : `/wishlist/${item.slug}`;
  const amount = isGift ? item.amountNgn : item.targetAmountNgn;
  const occasion = isGift
    ? (GIFT_THEMES.find((theme) => theme.id === item.themeId)?.label ?? "Any occasion")
    : "Wishlist";

  return (
    <Link href={href} className={styles.card}>
      <span className={styles.kind}>{isGift ? "Public gift" : "Public wishlist"}</span>
      <h2 className={styles.title}>
        {item.type === "wishlist" ? "A public wishlist" : "A gift for a special occasion"}
      </h2>
      <p className={styles.amount}>{formatNGN(amount)}</p>
      <dl className={styles.details}>
        <div>
          <dt>Occasion</dt>
          <dd>{occasion}</dd>
        </div>
        <div>
          <dt>Unlocks</dt>
          <dd>{formatUnlockDate(item.unlockAt)}</dd>
        </div>
      </dl>
      <span className={styles.linkLabel}>
        {isGift ? "Create a gift like this" : "View wishlist"} <span aria-hidden="true">→</span>
      </span>
    </Link>
  );
}

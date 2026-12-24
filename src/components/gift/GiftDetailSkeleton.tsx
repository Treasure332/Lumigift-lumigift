import { Skeleton } from "@/components/ui/Skeleton";
import styles from "./GiftDetailSkeleton.module.css";

/**
 * Loading placeholder for the gift detail page (`/gifts/[id]`), matching the
 * loaded layout: offline-banner slot, header (avatar + title + status badge),
 * amount, unlock line, message and call-to-action. Theme-aware via tokens.
 */
export function GiftDetailSkeleton() {
  return (
    <main className={styles.main} aria-busy="true" data-testid="gift-detail-skeleton">
      <span className="sr-only" role="status" aria-live="polite">
        Loading gift…
      </span>
      <Skeleton className={styles.banner} height={40} radius={8} />
      <div className={styles.card} aria-hidden="true">
        <div className={styles.header}>
          <div className={styles.titleBlock}>
            <Skeleton width={48} height={48} radius="50%" style={{ flexShrink: 0 }} />
            <div className={styles.titleText}>
              <Skeleton width="60%" height={20} />
              <Skeleton width="40%" height={16} />
            </div>
          </div>
          <Skeleton width={64} height={22} radius={999} />
        </div>
        <Skeleton width="50%" height={40} />
        <Skeleton width="70%" height={14} />
        <div className={styles.lines}>
          <Skeleton height={16} />
          <Skeleton width="85%" height={16} />
          <Skeleton width="60%" height={16} />
        </div>
        <Skeleton height={48} radius={8} />
      </div>
    </main>
  );
}

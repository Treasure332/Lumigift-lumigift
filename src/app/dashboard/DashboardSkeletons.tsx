import { GiftCardSkeleton } from "@/components/gift/GiftCardSkeleton";
import { Skeleton } from "@/components/ui/Skeleton";
import styles from "./page.module.css";

/**
 * Placeholder for the analytics metrics row. Uses the page's own `metrics` /
 * `metric` classes so the box metrics match the loaded content (CLS <= 0.1).
 */
export function AnalyticsSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-live="polite" data-testid="analytics-skeleton">
      <span className="sr-only">Loading gift analytics…</span>
      <div className={styles.metrics} aria-hidden="true">
        {Array.from({ length: 4 }, (_, i) => (
          <div className={styles.metric} key={i}>
            <Skeleton width="60%" height={14} />
            <Skeleton width="45%" height={28} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Placeholder for the search + status filter bar. */
export function FilterBarSkeleton() {
  return (
    <div className={styles.filterBar} aria-hidden="true" data-testid="filter-bar-skeleton">
      <div className={styles.searchField}>
        <Skeleton width={90} height={14} />
        <Skeleton height={38} />
      </div>
      <div className={styles.statusField}>
        <Skeleton width={50} height={14} />
        <Skeleton height={38} />
      </div>
    </div>
  );
}

/**
 * Full-page placeholder for the dashboard route (`loading.tsx`): title,
 * analytics section, filters and a grid of gift cards.
 */
export function DashboardPageSkeleton() {
  return (
    <div className={styles.page} aria-busy="true" data-testid="dashboard-skeleton">
      <div className="container">
        <h1 className={styles.title}>Your Gifts</h1>
        <section className={styles.analytics} aria-label="Gift analytics">
          <div className={styles.analyticsHeader} aria-hidden="true">
            <Skeleton width={140} height={24} />
            <Skeleton width={150} height={14} />
          </div>
          <AnalyticsSkeleton />
        </section>
        <FilterBarSkeleton />
        <div className={styles.grid}>
          <GiftCardSkeleton count={6} />
        </div>
      </div>
    </div>
  );
}

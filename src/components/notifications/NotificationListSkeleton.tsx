import { Skeleton } from "@/components/ui/Skeleton";
import styles from "./NotificationListSkeleton.module.css";

interface NotificationListSkeletonProps {
  /** Number of placeholder rows. */
  count?: number;
  /** Class of the loaded list (`ul`) so spacing matches exactly. */
  listClassName?: string;
  /** Class of a loaded notification row (`li`) so padding/border match exactly. */
  itemClassName?: string;
}

/**
 * Loading placeholder for the notifications list. Each row mirrors a loaded
 * notification: type badge + timestamp header, message lines and the
 * "mark as read" action row. Pass the page's own `list`/`item` classes to
 * guarantee identical box metrics.
 */
export function NotificationListSkeleton({
  count = 5,
  listClassName,
  itemClassName,
}: NotificationListSkeletonProps) {
  return (
    <ul className={listClassName} aria-label="Loading notifications" aria-busy="true">
      <li className="sr-only" role="status" aria-live="polite">
        Loading notifications…
      </li>
      {Array.from({ length: count }, (_, i) => (
        <li
          key={i}
          className={itemClassName}
          aria-hidden="true"
          data-testid="notification-skeleton"
        >
          <div className={styles.headerRow}>
            <Skeleton width={80} height={22} radius={6} />
            <Skeleton className={styles.spacer} width={120} height={14} />
          </div>
          <div className={styles.body}>
            <Skeleton height={14} />
            <Skeleton width="60%" height={14} />
          </div>
          <Skeleton width={96} height={26} radius={6} />
        </li>
      ))}
    </ul>
  );
}

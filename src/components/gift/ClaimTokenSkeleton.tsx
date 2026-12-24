import { Skeleton } from "@/components/ui/Skeleton";
import styles from "./ClaimTokenSkeleton.module.css";

/**
 * Placeholder shown on `/claim` while an SMS claim token is being validated
 * (session lookup + token resolution). Occupies the same space as the phone
 * form it replaces, so the page does not shift when validation finishes.
 */
export function ClaimTokenSkeleton() {
  return (
    <div className={styles.wrapper} aria-busy="true" data-testid="claim-token-skeleton">
      <span className="sr-only" role="status" aria-live="polite">
        Checking your claim link…
      </span>
      <div aria-hidden="true" style={{ display: "contents" }}>
        <Skeleton height={14} />
        <Skeleton width="80%" height={14} />
        <Skeleton height={44} radius={8} />
        <Skeleton height={44} radius={8} />
      </div>
    </div>
  );
}

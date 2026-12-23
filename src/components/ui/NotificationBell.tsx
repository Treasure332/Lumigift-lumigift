"use client";

/**
 * NotificationBell
 *
 * A bell icon button in the navbar that:
 *  - Shows an unread count badge when there are unread notifications
 *  - Polls /api/v1/notifications every 60 seconds for the unread count
 *  - Links to the /notifications page
 *  - Has a dynamic aria-label for screen readers
 *
 * Issue #153 — User notification center
 */

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import styles from "./NotificationBell.module.css";

const POLL_INTERVAL_MS = 60_000; // 60 seconds

export interface NotificationBellProps {
  /** Initial unread count used before the first fetch resolves (useful for SSR/stories). */
  initialUnreadCount?: number;
  /** Disables the bell (e.g. while the session is not ready). */
  disabled?: boolean;
  /** Shows a loading state instead of the bell icon. */
  loading?: boolean;
  /** When true, skips polling and renders the error state. */
  error?: boolean;
  /** Override the polling interval in milliseconds. */
  pollIntervalMs?: number;
}

export function NotificationBell({
  initialUnreadCount = 0,
  disabled = false,
  loading = false,
  error = false,
  pollIntervalMs = POLL_INTERVAL_MS,
}: NotificationBellProps = {}) {
  const [unreadCount, setUnreadCount] = useState(initialUnreadCount);
  const [hasError, setHasError] = useState(error);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  async function fetchUnreadCount() {
    try {
      const res = await fetch("/api/v1/notifications?limit=1");
      if (!res.ok) {
        setHasError(true);
        return;
      }
      const json = (await res.json()) as
        | { success: true; data: { unreadCount: number } }
        | { success: false };

      if (json.success) {
        setHasError(false);
        setUnreadCount(json.data.unreadCount);
      } else {
        setHasError(true);
      }
    } catch {
      // Network error — fail silently; badge stays at last known value
      setHasError(true);
    }
  }

  useEffect(() => {
    if (disabled || loading || error) return;

    fetchUnreadCount();

    intervalRef.current = setInterval(fetchUnreadCount, pollIntervalMs);

    return () => {
      if (intervalRef.current !== null) {
        clearInterval(intervalRef.current);
      }
    };
  }, [disabled, loading, error, pollIntervalMs]);

  const ariaLabel =
    unreadCount === 0
      ? "Notifications"
      : `Notifications, ${unreadCount} unread`;

  if (disabled) {
    return (
      <span
        className={styles.bell}
        aria-label="Notifications unavailable"
        aria-disabled="true"
        role="link"
      >
        <span className={styles.icon} aria-hidden="true">
          🔔
        </span>
      </span>
    );
  }

  if (loading) {
    return (
      <span
        className={styles.bell}
        aria-label="Loading notifications"
        aria-busy="true"
        role="status"
      >
        <span className={styles.icon} aria-hidden="true">
          ⏳
        </span>
      </span>
    );
  }

  if (error || hasError) {
    return (
      <Link
        href="/notifications"
        className={styles.bell}
        aria-label="Notifications (failed to load)"
      >
        <span className={styles.icon} aria-hidden="true">
          🔔
        </span>
        <span className={styles.badge} aria-hidden="true">
          !
        </span>
      </Link>
    );
  }

  return (
    <Link
      href="/notifications"
      className={styles.bell}
      aria-label={ariaLabel}
    >
      {/* Bell icon — pure CSS / unicode, no external dependency */}
      <span className={styles.icon} aria-hidden="true">
        🔔
      </span>

      {unreadCount > 0 && (
        <span className={styles.badge} aria-hidden="true">
          {unreadCount > 99 ? "99+" : unreadCount}
        </span>
      )}
    </Link>
  );
}

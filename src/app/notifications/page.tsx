"use client";

/**
 * /notifications — User notification centre
 *
 * Shows all lifecycle notifications for the authenticated user with:
 *  - Unread count in the page heading (aria-live so screen readers announce updates)
 *  - Read / unread visual distinction
 *  - "Mark all as read" action
 *  - "Mark as read" on individual items
 *  - Load-more pagination
 *  - 60-second polling for new notifications
 *  - Loading skeleton while fetching
 *  - Empty state when there are no notifications
 *
 * Issue #153 — User notification center
 */

import { useState, useEffect, useCallback } from "react";
import styles from "./page.module.css";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Notification {
  id: string;
  user_id: string;
  type: string;
  message: string;
  read_at: string | null;
  created_at: string;
  metadata: Record<string, unknown>;
}

interface NotificationsResponse {
  notifications: Notification[];
  unreadCount: number;
  total: number;
}

const PAGE_SIZE = 20;
const POLL_INTERVAL_MS = 60_000;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-NG", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const TYPE_CONFIG: Record<string, { label: string; icon: string }> = {
  gift_funded: { label: "Gift funded", icon: "💰" },
  gift_claimed: { label: "Gift claimed", icon: "🎁" },
  gift_reaction: { label: "Gift reaction", icon: "💬" },
  occasion_reminder: { label: "Occasion reminder", icon: "📅" },
  gift_received: { label: "Gift received", icon: "🎁" },
  gift_unlocked: { label: "Gift unlocked", icon: "🔓" },
  payment_confirmed: { label: "Payment confirmed", icon: "💳" },
  wish_fulfilled: { label: "Wish fulfilled", icon: "✨" },
  otp: { label: "Security", icon: "🔐" },
  system: { label: "System", icon: "🔔" },
};

function getTypeConfig(type: string): { label: string; icon: string } {
  return TYPE_CONFIG[type] ?? { label: type, icon: "🔔" };
}

// ─── Skeleton ─────────────────────────────────────────────────────────────────

function NotificationSkeleton() {
  return (
    <li className={`${styles.item} ${styles.skeleton}`} aria-hidden="true">
      <div className={styles.skeletonBadge} />
      <div className={styles.skeletonBody}>
        <div className={styles.skeletonLine} />
        <div className={`${styles.skeletonLine} ${styles.skeletonLineShort}`} />
      </div>
    </li>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function NotificationsPage() {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const requestNotifications = useCallback(
    async (limit = PAGE_SIZE, offset = 0): Promise<NotificationsResponse | null> => {
      try {
        const res = await fetch(`/api/v1/notifications?limit=${limit}&offset=${offset}`);
        const json = (await res.json()) as
          { success: true; data: NotificationsResponse } | { success: false; error: string };

        if (!json.success) {
          setError(json.error);
          return null;
        }

        setError(null);
        return json.data;
      } catch {
        setError("Failed to load notifications. Please try again.");
        return null;
      }
    },
    []
  );

  const fetchNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    const data = await requestNotifications();
    if (data) {
      setNotifications(data.notifications);
      setUnreadCount(data.unreadCount);
      setTotal(data.total);
    }
    setLoading(false);
  }, [requestNotifications]);

  useEffect(() => {
    fetchNotifications();
  }, [fetchNotifications]);

  useEffect(() => {
    const interval = setInterval(async () => {
      const data = await requestNotifications(Math.max(PAGE_SIZE, notifications.length));
      if (data) {
        setNotifications(data.notifications);
        setUnreadCount(data.unreadCount);
        setTotal(data.total);
      }
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [notifications.length, requestNotifications]);

  async function loadMore() {
    setLoadingMore(true);
    setError(null);
    const data = await requestNotifications(PAGE_SIZE, notifications.length);
    if (data) {
      setNotifications((prev) => {
        const knownIds = new Set(prev.map((notification) => notification.id));
        return [
          ...prev,
          ...data.notifications.filter((notification) => !knownIds.has(notification.id)),
        ];
      });
      setUnreadCount(data.unreadCount);
      setTotal(data.total);
    }
    setLoadingMore(false);
  }

  async function markAllRead() {
    setMarkingAll(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ all: true }),
      });
      const json = (await res.json()) as
        { success: true; data: { unreadCount: number } } | { success: false; error: string };

      if (!json.success) {
        setError(json.error);
        return;
      }

      setUnreadCount(json.data.unreadCount);
      setNotifications((prev) =>
        prev.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() }))
      );
    } catch {
      setError("Failed to mark notifications as read. Please try again.");
    } finally {
      setMarkingAll(false);
    }
  }

  async function markRead(id: string) {
    setMarkingId(id);
    setError(null);
    try {
      const res = await fetch("/api/v1/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [id] }),
      });
      const json = (await res.json()) as
        { success: true; data: { unreadCount: number } } | { success: false; error: string };

      if (!json.success) {
        setError(json.error);
        return;
      }

      setUnreadCount(json.data.unreadCount);
      setNotifications((prev) =>
        prev.map((n) =>
          n.id === id ? { ...n, read_at: n.read_at ?? new Date().toISOString() } : n
        )
      );
    } catch {
      setError("Failed to mark the notification as read. Please try again.");
    } finally {
      setMarkingId(null);
    }
  }

  return (
    <div className={styles.page}>
      <div className={`container ${styles.container}`}>
        {/* ── Header ────────────────────────────────────────────────────── */}
        <div className={styles.header}>
          <h1 className={styles.heading}>
            Notifications
            {/* aria-live so screen readers announce changes to unread count */}
            <span
              className={styles.unreadBadge}
              aria-live="polite"
              aria-atomic="true"
              aria-label={`${unreadCount} unread`}
            >
              {unreadCount > 0 && unreadCount}
            </span>
          </h1>

          {unreadCount > 0 && !loading && (
            <button
              type="button"
              className={styles.markAllButton}
              onClick={markAllRead}
              disabled={markingAll}
              aria-busy={markingAll}
            >
              {markingAll ? "Marking…" : "Mark all as read"}
            </button>
          )}
        </div>

        {/* ── Error state ───────────────────────────────────────────────── */}
        {error && (
          <p className={styles.errorMessage} role="alert">
            {error}
          </p>
        )}

        {/* ── Loading skeleton ─────────────────────────────────────────── */}
        {loading && (
          <ul className={styles.list} aria-label="Loading notifications" aria-busy="true">
            {Array.from({ length: 5 }).map((_, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <NotificationSkeleton key={i} />
            ))}
          </ul>
        )}

        {/* ── Empty state ───────────────────────────────────────────────── */}
        {!loading && !error && notifications.length === 0 && (
          <div className={styles.emptyState} role="status">
            <span className={styles.emptyIcon} aria-hidden="true">
              🔔
            </span>
            <p className={styles.emptyText}>You have no notifications yet.</p>
          </div>
        )}

        {/* ── Notification list ─────────────────────────────────────────── */}
        {!loading && notifications.length > 0 && (
          <>
            <ul
              className={styles.list}
              aria-label={`${total} notification${total !== 1 ? "s" : ""}`}
            >
              {notifications.map((n) => {
                const isUnread = !n.read_at;
                const typeConfig = getTypeConfig(n.type);
                const content = (
                  <>
                    <span className={styles.typeIcon} aria-hidden="true">
                      {typeConfig.icon}
                    </span>
                    <span className={styles.itemContent}>
                      <span className={styles.itemHeader}>
                        <span className={styles.typeBadge} data-type={n.type}>
                          {typeConfig.label}
                        </span>
                        <span className={styles.readStatus}>{isUnread ? "Unread" : "Read"}</span>
                        <time
                          className={styles.timestamp}
                          dateTime={n.created_at}
                          title={n.created_at}
                        >
                          {formatDate(n.created_at)}
                        </time>
                      </span>

                      <span className={styles.message}>{n.message}</span>

                      {isUnread && (
                        <span className={styles.markReadText}>
                          {markingId === n.id ? "Marking…" : "Mark as read"}
                        </span>
                      )}
                    </span>
                  </>
                );

                return (
                  <li
                    key={n.id}
                    className={`${styles.item} ${isUnread ? styles.unread : styles.read}`}
                  >
                    {isUnread ? (
                      <button
                        type="button"
                        className={styles.notificationButton}
                        onClick={() => markRead(n.id)}
                        disabled={markingId === n.id}
                        aria-busy={markingId === n.id}
                        aria-label="Mark this notification as read"
                      >
                        {content}
                      </button>
                    ) : (
                      <div className={styles.notificationContent}>{content}</div>
                    )}
                  </li>
                );
              })}
            </ul>

            <p className={styles.total}>
              Showing {notifications.length} of {total} notification
              {total !== 1 ? "s" : ""}
            </p>

            {notifications.length < total && (
              <button
                type="button"
                className={styles.loadMoreButton}
                onClick={loadMore}
                disabled={loadingMore}
                aria-busy={loadingMore}
              >
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

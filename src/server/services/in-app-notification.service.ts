/**
 * In-app notification writer (Issue #699 — notification centre)
 *
 * Inserts rows into the `notifications` table that back GET/PATCH
 * /api/v1/notifications. Gift lifecycle code calls these helpers after the
 * state change has committed.
 *
 * Recipients are resolved by SHA-256 phone hash because gifts only store the
 * hashed recipient phone. Unregistered recipients have no user row, so the
 * insert matches nothing and is a no-op by design.
 *
 * All writes are best-effort: failures are logged and never propagate, so a
 * notification problem cannot break a gift status transition.
 */

import pool from "@/lib/db";

export type InAppNotificationType =
  | "gift_received"
  | "gift_unlocked"
  | "gift_claimed"
  | "gift_expiry_warning";

export type NotificationTarget = { userId: string } | { phoneHash: string };

/**
 * Records one in-app notification for the target user.
 *
 * @param target   - Either a known user ID, or a recipient phone hash to resolve.
 * @param type     - Notification type shown in the notification centre.
 * @param message  - Human-readable body.
 * @param giftId   - Gift the notification refers to (stored in metadata).
 */
export async function recordInAppNotification(
  target: NotificationTarget,
  type: InAppNotificationType,
  message: string,
  giftId: string
): Promise<void> {
  const metadata = JSON.stringify({ giftId });
  try {
    if ("userId" in target) {
      await pool.query(
        `INSERT INTO notifications (user_id, type, message, metadata)
         VALUES ($1, $2, $3, $4)`,
        [target.userId, type, message, metadata]
      );
    } else {
      await pool.query(
        `INSERT INTO notifications (user_id, type, message, metadata)
         SELECT id, $2, $3, $4 FROM users
          WHERE phone_hash = $1 AND deleted_at IS NULL`,
        [target.phoneHash, type, message, metadata]
      );
    }
  } catch (err: unknown) {
    console.error("[in-app-notification] failed to record notification", { type, giftId, err });
  }
}

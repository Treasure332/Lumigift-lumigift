import { createHash, randomBytes, randomUUID } from "crypto";
import pool from "@/lib/db";
import { verifyOtp } from "@/lib/otp";
import { AppError } from "@/server/errors";
import { createAuditLog } from "./audit.service";
import { CANCELLABLE_STATUSES, cancelGiftForSender } from "./cancellation.service";
import { getGiftsBySender, getGiftsByRecipient, hashPhone } from "./gift.service";
import {
  getTransactionHistoryByCursor,
  type TransactionRecord,
} from "./transaction-history.service";
import { serverConfig } from "@/server/config";
import { sendNotification, NotificationChannel } from "./notification.service";
import type { Gift, GiftStatus } from "@/types";

/**
 * Data subject access (export) and erasure (deletion) workflows — Issue #145.
 *
 * Both workflows:
 *  - run only for the authenticated user, on their own data;
 *  - are recorded in `data_subject_requests` *and* the append-only `audit_logs`;
 *  - keep the financial records we are legally required to retain.
 *
 * Retention exceptions are documented in
 * docs/security/data-retention-and-subject-access.md.
 */

export interface RequestContext {
  userId: string;
  phone: string;
  ipAddress?: string;
  userAgent?: string;
}

/** Sender-side statuses that can still be cancelled or refunded before erasure. */
const ACTIVE_GIFT_STATUSES: ReadonlySet<GiftStatus> = new Set<GiftStatus>([
  "pending_payment",
  "funded",
  "locked",
  "unlocked",
]);

export const EXPORT_FORMAT_VERSION = "1";

export interface DataExport {
  formatVersion: string;
  generatedAt: string;
  profile: Record<string, unknown> | null;
  notificationPreferences: Record<string, unknown>[];
  knownDevices: Record<string, unknown>[];
  giftsSent: Omit<Gift, "recipientPhoneHash">[];
  giftsReceived: Omit<Gift, "recipientPhoneHash" | "senderId">[];
  transactions: TransactionRecord[];
  auditTrail: Record<string, unknown>[];
  dataSubjectRequests: Record<string, unknown>[];
}

async function getAllTransactions(userId: string): Promise<TransactionRecord[]> {
  const transactions: TransactionRecord[] = [];
  let cursor: string | undefined;

  do {
    const page = await getTransactionHistoryByCursor(userId, { cursor, limit: 50 });
    transactions.push(...page.items);
    cursor = page.nextCursor ?? undefined;
    if (!page.hasMore) break;
  } while (cursor);

  return transactions;
}

async function recordRequest(
  ctx: RequestContext,
  requestType: "export" | "deletion",
  status: "completed" | "rejected",
  reason?: string
): Promise<void> {
  await pool.query(
    "INSERT INTO data_subject_requests (user_id, request_type, status, reason, ip_address, user_agent, completed_at) VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $3 = 'completed' THEN NOW() END)",
    [ctx.userId, requestType, status, reason ?? null, ctx.ipAddress ?? null, ctx.userAgent ?? null]
  );
}

/**
 * Builds a machine-readable export of everything we hold about the user.
 * Gifts received are projected without the sender's ID so the export never
 * discloses another person's identifiers.
 */
export async function exportUserData(ctx: RequestContext): Promise<DataExport> {
  const [profile, prefs, devices, audit, requests, transactions] = await Promise.all([
    pool.query(
      "SELECT id, phone, email, name, display_name, role, created_at, updated_at FROM users WHERE id = $1 AND deleted_at IS NULL",
      [ctx.userId]
    ),
    pool.query(
      "SELECT channel, category, enabled, updated_at FROM user_notification_preferences WHERE user_id = $1",
      [ctx.userId]
    ),
    pool.query(
      "SELECT fingerprint, last_seen_at, created_at FROM known_devices WHERE user_id = $1",
      [ctx.userId]
    ),
    pool.query(
      "SELECT event_type, gift_id, amount_ngn, amount_usdc, timestamp, metadata FROM audit_logs WHERE user_id = $1 ORDER BY timestamp DESC",
      [ctx.userId]
    ),
    pool.query(
      "SELECT request_type, status, reason, requested_at, completed_at FROM data_subject_requests WHERE user_id = $1 ORDER BY requested_at DESC",
      [ctx.userId]
    ),
    getAllTransactions(ctx.userId),
  ]);

  if (!profile.rows[0]) {
    throw new AppError("NOT_FOUND", "User not found", 404);
  }

  const giftsSent = (await getGiftsBySender(ctx.userId)).map(
    ({ recipientPhoneHash: _hash, ...gift }) => gift
  );
  const giftsReceived = (await getGiftsByRecipient(ctx.phone)).map(
    ({ recipientPhoneHash: _h, senderId: _s, ...rest }) => rest
  );

  await recordRequest(ctx, "export", "completed");
  await createAuditLog({
    eventType: "data_export_requested",
    userId: ctx.userId,
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });

  return {
    formatVersion: EXPORT_FORMAT_VERSION,
    generatedAt: new Date().toISOString(),
    profile: profile.rows[0],
    notificationPreferences: prefs.rows,
    knownDevices: devices.rows,
    giftsSent,
    giftsReceived,
    transactions,
    auditTrail: audit.rows,
    dataSubjectRequests: requests.rows,
  };
}

/** Re-authenticates an export request with a single-use OTP before collecting data. */
export async function requestUserDataExport(ctx: RequestContext, otp: string): Promise<DataExport> {
  const verification = await verifyOtp(ctx.phone, otp);
  if (!verification.success) {
    await recordRequest(ctx, "export", "rejected", "verification_failed");
    await createAuditLog({
      eventType: "data_export_rejected",
      userId: ctx.userId,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      metadata: { reason: "verification_failed" },
    });
    throw new AppError(
      "VERIFICATION_FAILED",
      "We couldn't verify that code. Please try again.",
      401
    );
  }

  return exportUserData(ctx);
}

async function rejectDeletion(
  ctx: RequestContext,
  reason: string,
  error: AppError
): Promise<never> {
  await recordRequest(ctx, "deletion", "rejected", reason);
  await createAuditLog({
    eventType: "data_deletion_rejected",
    userId: ctx.userId,
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
    metadata: { reason },
  });
  throw error;
}

/**
 * Erases the user's personal data after re-verifying phone ownership with a
 * fresh OTP. Cancellable gifts are cancelled and eligible payments refunded
 * before the user's identifying data is anonymised.
 *
 * @throws {@link AppError} `VERIFICATION_FAILED` (401) if the OTP is wrong.
 * @throws {@link AppError} `REFUND_FAILED` (502) when any pending gift cannot
 *   be cancelled or refunded.
 */
export async function deleteUserData(
  ctx: RequestContext,
  otp: string
): Promise<{ cancelledGifts: number }> {
  await createAuditLog({
    eventType: "data_deletion_requested",
    userId: ctx.userId,
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });

  const verification = await verifyOtp(ctx.phone, otp);
  if (!verification.success) {
    await rejectDeletion(
      ctx,
      "verification_failed",
      new AppError("VERIFICATION_FAILED", "We couldn't verify that code. Please try again.", 401)
    );
  }

  const cancellableGifts = (await getGiftsBySender(ctx.userId)).filter((gift) =>
    CANCELLABLE_STATUSES.has(gift.status)
  );
  let cancelledGifts = 0;
  try {
    for (const gift of cancellableGifts) {
      await cancelGiftForSender(gift);
      cancelledGifts++;
    }
  } catch (err) {
    await rejectDeletion(
      ctx,
      "gift_cancellation_failed",
      err instanceof AppError
        ? err
        : new AppError(
            "GIFT_CANCELLATION_FAILED",
            "We couldn't cancel and refund all pending gifts. Please try again or contact support.",
            502,
            err
          )
    );
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM user_notification_preferences WHERE user_id = $1", [
      ctx.userId,
    ]);
    await client.query("DELETE FROM known_devices WHERE user_id = $1", [ctx.userId]);
    await client.query("DELETE FROM suspicious_login_reports WHERE user_id = $1", [ctx.userId]);
    // Plaintext phone on invitations addressed to this user; the hash stays for audit.
    await client.query(
      "UPDATE gift_invitations SET recipient_phone = '[redacted]' WHERE recipient_phone_hash = $1",
      [hashPhone(ctx.phone)]
    );
    // Retain financial records while removing personal details from gifts.
    await client.query(
      `UPDATE gifts
       SET recipient_name = 'Deleted user', recipient_email = NULL,
           message = NULL, media_url = NULL, updated_at = NOW()
       WHERE sender_id = $1 AND deleted_at IS NULL`,
      [ctx.userId]
    );
    await client.query(
      `UPDATE gifts
       SET recipient_name = 'Deleted user', recipient_email = NULL, updated_at = NOW()
       WHERE recipient_phone_hash = $1 AND deleted_at IS NULL`,
      [hashPhone(ctx.phone)]
    );
    // Overwrite identifying user fields but keep the row for financial references.
    const userUpdate = await client.query(
      `UPDATE users
       SET phone = 'deleted:' || id, phone_hash = NULL, name = 'Deleted user',
           display_name = 'Deleted user',
           email = NULL, scheduled_deletion_at = NULL, deletion_cancel_token = NULL,
           deleted_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL`,
      [ctx.userId]
    );
    if (userUpdate.rowCount === 0) {
      throw new AppError("NOT_FOUND", "User not found", 404);
    }
    const anonymisedPhone = createHash("sha256")
      .update(`${randomBytes(32).toString("hex")}:${ctx.phone}`)
      .digest("hex");
    await client.query(
      `INSERT INTO account_deletion_log
         (user_id, anonymised_phone, cancelled_gifts, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5)`,
      [ctx.userId, anonymisedPhone, cancelledGifts, ctx.ipAddress ?? null, ctx.userAgent ?? null]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await recordRequest(ctx, "deletion", "completed");
  await createAuditLog({
    eventType: "data_deletion_completed",
    userId: ctx.userId,
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
    metadata: { cancelledGifts },
  });

  return { cancelledGifts };
}

// ─── Grace-period account deletion (Issue #516) ───────────────────────────────

/** Statuses with money in flight — a scheduled deletion must wait for them. */
const DELETION_GRACE_PERIOD_DAYS = 30;

interface UserContactRow {
  id: string;
  phone: string;
  email: string | null;
}

/**
 * Initiates account deletion: sets `scheduled_deletion_at` 30 days out and
 * emails/SMSes a reactivation (cancel) link. No PII is touched yet — the
 * permanent purge happens in {@link purgeExpiredAccountDeletions} once the
 * grace period elapses. Re-verifies phone ownership via a fresh OTP first.
 *
 * @throws {@link AppError} `VERIFICATION_FAILED` (401) if the OTP is wrong.
 * @throws {@link AppError} `ACCOUNT_HAS_ACTIVE_GIFTS` (409) while any sent gift
 *   still has money in flight.
 */
export async function scheduleAccountDeletion(
  ctx: RequestContext,
  otp: string
): Promise<{ scheduledDeletionAt: string }> {
  await createAuditLog({
    eventType: "data_deletion_requested",
    userId: ctx.userId,
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
  });

  const verification = await verifyOtp(ctx.phone, otp);
  if (!verification.success) {
    await rejectDeletion(
      ctx,
      "verification_failed",
      new AppError("VERIFICATION_FAILED", "We couldn't verify that code. Please try again.", 401)
    );
  }

  const active = (await getGiftsBySender(ctx.userId)).filter((g) =>
    ACTIVE_GIFT_STATUSES.has(g.status)
  );
  if (active.length > 0) {
    await rejectDeletion(
      ctx,
      "active_gifts",
      new AppError(
        "ACCOUNT_HAS_ACTIVE_GIFTS",
        `You have ${active.length} gift(s) still in progress. Cancel them or wait until they are claimed before deleting your account.`,
        409
      )
    );
  }

  const scheduledDeletionAt = new Date(
    Date.now() + DELETION_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000
  );
  const cancelToken = randomUUID();

  const { rows } = await pool.query<UserContactRow>(
    `UPDATE users
     SET scheduled_deletion_at = $1, deletion_cancel_token = $2, updated_at = NOW()
     WHERE id = $3 AND deleted_at IS NULL
     RETURNING id, phone, email`,
    [scheduledDeletionAt.toISOString(), cancelToken, ctx.userId]
  );

  if (rows.length === 0) {
    throw new AppError("NOT_FOUND", "User not found", 404);
  }

  const cancelUrl = `${serverConfig.app.url}/account/deletion/cancel?token=${cancelToken}`;
  const contact = rows[0];

  if (contact.email) {
    await sendNotification(
      NotificationChannel.Email,
      { type: "account_deletion_scheduled", to: contact.email, cancelUrl },
      { dedupKey: `account-deletion:email:${cancelToken}` }
    );
  } else {
    await sendNotification(
      NotificationChannel.Sms,
      { type: "account_deletion_scheduled", phone: contact.phone, cancelUrl },
      { dedupKey: `account-deletion:sms:${cancelToken}` }
    );
  }

  await recordRequest(ctx, "deletion", "completed", "grace_period_scheduled");
  await createAuditLog({
    eventType: "data_deletion_completed",
    userId: ctx.userId,
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent,
    metadata: {
      scheduledDeletionAt: scheduledDeletionAt.toISOString(),
      status: "pending_grace_period",
    },
  });

  return { scheduledDeletionAt: scheduledDeletionAt.toISOString() };
}

/**
 * Cancels a pending account deletion via the single-use token issued by
 * {@link scheduleAccountDeletion}. Clears `scheduled_deletion_at` so the
 * purge job skips this account.
 */
export async function cancelAccountDeletion(token: string): Promise<{ userId: string } | null> {
  const { rows } = await pool.query<{ id: string }>(
    `UPDATE users
     SET scheduled_deletion_at = NULL, deletion_cancel_token = NULL, updated_at = NOW()
     WHERE deletion_cancel_token = $1 AND deleted_at IS NULL
     RETURNING id`,
    [token]
  );
  if (rows.length === 0) return null;

  const userId = rows[0].id;
  await createAuditLog({
    eventType: "data_deletion_rejected",
    userId,
    metadata: { reason: "cancelled_by_user" },
  });
  return { userId };
}

/**
 * Cron entry point: permanently anonymises every account whose grace period
 * has elapsed. Reuses the same PII-overwrite + cascading redaction logic as
 * the original immediate-deletion flow, so financial records stay linked
 * but personal identifiers are gone.
 */
export async function purgeExpiredAccountDeletions(): Promise<{ purged: number }> {
  const { rows } = await pool.query<{ id: string; phone: string }>(
    `SELECT id, phone FROM users
     WHERE scheduled_deletion_at IS NOT NULL
       AND scheduled_deletion_at <= NOW()
       AND deleted_at IS NULL`
  );

  let purged = 0;
  for (const row of rows) {
    try {
      await purgeOneAccount(row.id, row.phone);
      purged++;
    } catch (err) {
      console.error(`[privacy] failed to purge account ${row.id}:`, (err as Error).message);
    }
  }
  return { purged };
}

async function purgeOneAccount(userId: string, phone: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM user_notification_preferences WHERE user_id = $1", [userId]);
    await client.query("DELETE FROM known_devices WHERE user_id = $1", [userId]);
    await client.query(
      "UPDATE gift_invitations SET recipient_phone = '[redacted]' WHERE recipient_phone_hash = $1",
      [hashPhone(phone)]
    );
    await client.query(
      `UPDATE users
       SET phone = 'deleted:' || id, name = 'Deleted user',
           display_name = 'Deleted user', email = NULL,
           scheduled_deletion_at = NULL, deletion_cancel_token = NULL,
           deleted_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [userId]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const redactedGifts = await redactGiftsForErasedSender(userId);
  await createAuditLog({
    eventType: "data_deletion_completed",
    userId,
    metadata: { redactedGifts, status: "purged" },
  });
}

// ─── Scheduled retention purge (Issue #693) ──────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
const REDACTED = "[redacted]";

/**
 * Retention windows from docs/privacy-data-retention.md §9. Changing a value
 * here requires the same change in that document.
 */
export const RETENTION_WINDOWS_DAYS = {
  expiredGiftRecipientPii: 2 * 365,
  cancelledGiftRecipientPii: 183,
  cspViolationReports: 90,
  deviceTracking: 365,
} as const;

interface RetentionStep {
  name: string;
  /** Counts the rows the purge would touch (used by dry-run). */
  countSql: string;
  /** Anonymises or deletes the same rows. */
  purgeSql: string;
  params: unknown[];
}

/**
 * Gift recipient-PII steps for one gift status. Invitations come first: their
 * WHERE clause keys off the gift rows, and the gift UPDATE stops matching once
 * `recipient_name` is overwritten.
 */
function giftPiiSteps(label: string, status: GiftStatus, cutoff: Date): RetentionStep[] {
  const giftWhere = `status = '${status}' AND updated_at < $1 AND recipient_name <> '${REDACTED}'`;
  const inviteWhere = `recipient_phone <> '${REDACTED}' AND gift_id IN (SELECT id::text FROM gifts WHERE ${giftWhere})`;
  return [
    {
      name: `${label}.invitations`,
      countSql: `SELECT COUNT(*)::int AS n FROM gift_invitations WHERE ${inviteWhere}`,
      purgeSql: `UPDATE gift_invitations SET recipient_phone = '${REDACTED}', updated_at = NOW() WHERE ${inviteWhere}`,
      params: [cutoff],
    },
    {
      name: label,
      countSql: `SELECT COUNT(*)::int AS n FROM gifts WHERE ${giftWhere}`,
      purgeSql: `UPDATE gifts
         SET recipient_name = '${REDACTED}', recipient_email = NULL, message = NULL,
             media_url = NULL, updated_at = NOW()
         WHERE ${giftWhere}`,
      params: [cutoff],
    },
  ];
}

function buildRetentionSteps(now: Date): RetentionStep[] {
  const cutoffFor = (days: number) => new Date(now.getTime() - days * DAY_MS);
  return [
    ...giftPiiSteps(
      "expiredGiftRecipientPii",
      "expired",
      cutoffFor(RETENTION_WINDOWS_DAYS.expiredGiftRecipientPii)
    ),
    ...giftPiiSteps(
      "cancelledGiftRecipientPii",
      "cancelled",
      cutoffFor(RETENTION_WINDOWS_DAYS.cancelledGiftRecipientPii)
    ),
    {
      name: "cspViolationReports",
      countSql: "SELECT COUNT(*)::int AS n FROM csp_violation_reports WHERE reported_at < $1",
      purgeSql: "DELETE FROM csp_violation_reports WHERE reported_at < $1",
      params: [cutoffFor(RETENTION_WINDOWS_DAYS.cspViolationReports)],
    },
    {
      name: "deviceTracking",
      countSql: "SELECT COUNT(*)::int AS n FROM known_devices WHERE last_seen_at < $1",
      purgeSql: "DELETE FROM known_devices WHERE last_seen_at < $1",
      params: [cutoffFor(RETENTION_WINDOWS_DAYS.deviceTracking)],
    },
  ];
}

export interface RetentionPurgeResult {
  dryRun: boolean;
  /** Rows purged (or, in dry-run, rows that would be purged) per step. */
  affected: Record<string, number>;
}

/**
 * Cron entry point (weekly). Anonymises recipient PII on expired and cancelled
 * gifts and deletes CSP reports and device fingerprints past their retention
 * window. Gift rows are never deleted (see migrations/0008_soft_delete_gifts.sql);
 * only PII columns are overwritten so financial records stay linked.
 *
 * With `dryRun` the same predicates are counted and nothing is changed or
 * audited.
 */
export async function purgeExpiredRetentionData(
  options: { dryRun?: boolean; now?: Date } = {}
): Promise<RetentionPurgeResult> {
  const dryRun = options.dryRun ?? false;
  const steps = buildRetentionSteps(options.now ?? new Date());
  const affected: Record<string, number> = {};

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const step of steps) {
      if (dryRun) {
        const { rows } = await client.query<{ n: number }>(step.countSql, step.params);
        affected[step.name] = rows[0].n;
      } else {
        const { rowCount } = await client.query(step.purgeSql, step.params);
        affected[step.name] = rowCount ?? 0;
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  if (!dryRun) {
    await createAuditLog({
      eventType: "data_retention_purged",
      metadata: { affected },
    });
  }

  return { dryRun, affected };
}

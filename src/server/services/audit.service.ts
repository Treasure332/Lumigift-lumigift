import pool from "@/lib/db";

export const MAX_AUDIT_LOG_LIMIT = 100;

export type AuditEventType =
  | "gift_created"
  | "payment_received"
  | "gift_funded"
  | "gift_claimed"
  | "gift_cancelled"
  | "payment_failed"
  | "gift_refunded"
  // Stellar submission idempotency (Issue #336)
  | "stellar_tx_submission"
  // Data subject requests (Issue #145)
  | "data_export_requested"
  | "data_export_rejected"
  | "data_deletion_requested"
  | "data_deletion_completed"
  | "data_deletion_rejected"
  // Support case assignment (Issue #520)
  | "support_case_assigned"
  | "support_case_unassigned"
  | "support_case_reassigned"
  // Duplicate registration attempt (Issue #522)
  | "registration_duplicate_attempt"
  // Scheduled retention purge (Issue #693)
  | "data_retention_purged"
  // Admin actions (Issue #649)
  | "admin_gift_moderation"
  | "admin_role_change"
  | "admin_status_override"
  | "admin_grace_period_change"
  | "admin_support_reply"
  | "admin_referral_view"
  | "admin_reconciliation_view"
  | "admin_audit_log_view";

export interface AuditLogEntry {
  eventType: AuditEventType;
  userId?: string;
  giftId?: string;
  amountNgn?: number;
  amountUsdc?: string;
  ipAddress?: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Creates an audit log entry for a financial operation.
 * This function is append-only and should be called atomically with the main operation.
 *
 * @param entry - The audit log entry to create
 * @returns The created audit log ID
 */
export async function createAuditLog(entry: AuditLogEntry): Promise<string> {
  const { eventType, userId, giftId, amountNgn, amountUsdc, ipAddress, userAgent, metadata } =
    entry;

  const result = await pool.query<{ id: string }>(
    `INSERT INTO audit_logs (
      event_type,
      user_id,
      gift_id,
      amount_ngn,
      amount_usdc,
      ip_address,
      user_agent,
      metadata
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id`,
    [
      eventType,
      userId ?? null,
      giftId ?? null,
      amountNgn ?? null,
      amountUsdc ?? null,
      ipAddress ?? null,
      userAgent ?? null,
      metadata ? JSON.stringify(metadata) : null,
    ]
  );

  return result.rows[0].id;
}

export interface AdminAuditLogInput {
  /** Identifier of the admin performing the action. */
  actor: string;
  /** The admin action performed (must be an admin_* event type). */
  action: AdminAuditEventType;
  /** Type of the resource affected (e.g. "gift", "user", "support_case"). */
  resourceType: string;
  /** Identifier of the affected resource. */
  resourceId: string;
  /** Optional gift the action relates to, enabling per-gift audit trails. */
  giftId?: string;
  /** Additional structured context for the action. */
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

export type AdminAuditEventType = Extract<AuditEventType, `admin_${string}`>;

/**
 * Records an admin action in the audit log.
 *
 * The actor, action, resource type and resource id are always persisted in the
 * metadata payload so that admin actions remain queryable even when the
 * resource is not a gift or user.
 *
 * @param input - Description of the admin action
 * @returns The created audit log ID
 */
export async function logAdminAction(input: AdminAuditLogInput): Promise<string> {
  const { actor, action, resourceType, resourceId, giftId, metadata, ipAddress, userAgent } =
    input;

  return createAuditLog({
    eventType: action,
    userId: actor,
    giftId,
    ipAddress,
    userAgent,
    metadata: {
      ...(metadata ?? {}),
      actor,
      action,
      resourceType,
      resourceId,
    },
  });
}

export interface AuditLogQuery {
  userId?: string;
  giftId?: string;
  eventType?: AuditEventType;
  startDate?: Date;
  endDate?: Date;
  limit?: number;
  offset?: number;
}

export interface AuditLogResult {
  id: string;
  eventType: AuditEventType;
  userId: string | null;
  giftId: string | null;
  amountNgn: number | null;
  amountUsdc: string | null;
  timestamp: Date;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown> | null;
}

/**
 * Queries audit logs with optional filters.
 * Used by admin interface for compliance and dispute resolution.
 *
 * @param query - Filter criteria for audit logs
 * @returns Array of matching audit log entries
 */
export async function queryAuditLogs(
  query: AuditLogQuery
): Promise<{ logs: AuditLogResult[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  let paramIndex = 1;

  if (query.userId) {
    conditions.push(`user_id = $${paramIndex++}`);
    params.push(query.userId);
  }

  if (query.giftId) {
    conditions.push(`gift_id = $${paramIndex++}`);
    params.push(query.giftId);
  }

  if (query.eventType) {
    conditions.push(`event_type = $${paramIndex++}`);
    params.push(query.eventType);
  }

  if (query.startDate) {
    conditions.push(`timestamp >= $${paramIndex++}`);
    params.push(query.startDate);
  }

  if (query.endDate) {
    conditions.push(`timestamp <= $${paramIndex++}`);
    params.push(query.endDate);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countResult = await pool.query<{ count: string }>(
    `SELECT COUNT(*) as count FROM audit_logs ${whereClause}`,
    params
  );

  const total = parseInt(countResult.rows[0].count, 10);

  const limit = Math.min(MAX_AUDIT_LOG_LIMIT, Math.max(1, query.limit ?? 50));
  const offset = Math.max(0, query.offset ?? 0);

  const result = await pool.query<{
    id: string;
    event_type: AuditEventType;
    user_id: string | null;
    gift_id: string | null;
    amount_ngn: number | null;
    amount_usdc: string | null;
    timestamp: Date;
    ip_address: string | null;
    user_agent: string | null;
    metadata: Record<string, unknown> | null;
  }>(
    `SELECT
      id,
      event_type,
      user_id,
      gift_id,
      amount_ngn,
      amount_usdc,
      timestamp,
      ip_address,
      user_agent,
      metadata
    FROM audit_logs
    ${whereClause}
    ORDER BY timestamp DESC
    LIMIT $${paramIndex++} OFFSET $${paramIndex++}`,
    [...params, limit, offset]
  );

  const logs = result.rows.map((row) => ({
    id: row.id,
    eventType: row.event_type,
    userId: row.user_id,
    giftId: row.gift_id,
    amountNgn: row.amount_ngn,
    amountUsdc: row.amount_usdc,
    timestamp: row.timestamp,
    ipAddress: row.ip_address,
    userAgent: row.user_agent,
    metadata: row.metadata,
  }));

  return { logs, total };
}

/** Batch size used when streaming audit logs for export. */
export const AUDIT_LOG_STREAM_BATCH_SIZE = 500;

/**
 * Builds the shared WHERE clause and params for audit log filters.
 * Used by both the paginated query and the streaming export query.
 */
function buildAuditLogFilters(query: AuditLogQuery): {
  whereClause: string;
  params: unknown[];
} {
  const conditions: string[] = [];
  const params: unknown[] = [];
  let paramIndex = 1;

  if (query.userId) {
    conditions.push(`user_id = $${paramIndex++}`);
    params.push(query.userId);
  }

  if (query.giftId) {
    conditions.push(`gift_id = $${paramIndex++}`);
    params.push(query.giftId);
  }

  if (query.eventType) {
    conditions.push(`event_type = $${paramIndex++}`);
    params.push(query.eventType);
  }

  if (query.startDate) {
    conditions.push(`timestamp >= $${paramIndex++}`);
    params.push(query.startDate);
  }

  if (query.endDate) {
    conditions.push(`timestamp <= $${paramIndex++}`);
    params.push(query.endDate);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  return { whereClause, params };
}

/**
 * Streams audit logs matching the given filters in batches.
 * Pages through the table using LIMIT/OFFSET so arbitrarily large result
 * sets can be exported without loading everything into memory.
 *
 * @param query - Filter criteria for audit logs
 * @param batchSize - Number of rows fetched per batch
 * @yields Batches of matching audit log entries
 */
export async function* queryAuditLogsStream(
  query: AuditLogQuery,
  batchSize: number = AUDIT_LOG_STREAM_BATCH_SIZE
): AsyncGenerator<AuditLogResult[], void, unknown> {
  const { whereClause, params } = buildAuditLogFilters(query);
  const size = Math.max(1, batchSize);
  let offset = Math.max(0, query.offset ?? 0);

  for (;;) {
    const result = await pool.query<{
      id: string;
      event_type: AuditEventType;
      user_id: string | null;
      gift_id: string | null;
      amount_ngn: number | null;
      amount_usdc: string | null;
      timestamp: Date;
      ip_address: string | null;
      user_agent: string | null;
      metadata: Record<string, unknown> | null;
    }>(
      `SELECT
        id,
        event_type,
        user_id,
        gift_id,
        amount_ngn,
        amount_usdc,
        timestamp,
        ip_address,
        user_agent,
        metadata
      FROM audit_logs
      ${whereClause}
      ORDER BY timestamp DESC, id DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, size, offset]
    );

    if (result.rows.length === 0) {
      return;
    }

    yield result.rows.map((row) => ({
      id: row.id,
      eventType: row.event_type,
      userId: row.user_id,
      giftId: row.gift_id,
      amountNgn: row.amount_ngn,
      amountUsdc: row.amount_usdc,
      timestamp: row.timestamp,
      ipAddress: row.ip_address,
      userAgent: row.user_agent,
      metadata: row.metadata,
    }));

    if (result.rows.length < size) {
      return;
    }

    offset += result.rows.length;
  }
}

/**
 * Returns the audit trail for a single gift, ordered newest first.
 * Used by the admin dashboard to display the history of a gift.
 *
 * @param giftId - The gift whose audit trail should be returned
 * @param options - Optional pagination controls
 * @returns The audit log entries for the gift and the total count
 */
export async function getGiftAuditTrail(
  giftId: string,
  options: { limit?: number; offset?: number } = {}
): Promise<{ logs: AuditLogResult[]; total: number }> {
  return queryAuditLogs({
    giftId,
    limit: options.limit,
    offset: options.offset,
  });
}

/** Retention period for audit logs: 2 years (see docs/privacy-data-retention.md). */
export const AUDIT_LOG_RETENTION_YEARS = 2;

/**
 * Computes the cutoff date before which audit logs are eligible for purge.
 *
 * @param now - Reference time (defaults to the current time)
 * @returns The cutoff timestamp; entries older than this are past retention
 */
export function getAuditLogRetentionCutoff(now: Date = new Date()): Date {
  const cutoff = new Date(now.getTime());
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - AUDIT_LOG_RETENTION_YEARS);
  return cutoff;
}

/**
 * Deletes audit log entries older than the 2 year retention period.
 *
 * This is intended to be run by a scheduled maintenance job using a database
 * role that is permitted to delete from `audit_logs`; the application role
 * itself is restricted to append-only access.
 *
 * @param now - Reference time used to compute the retention cutoff
 * @returns The number of deleted rows
 */
export async function purgeExpiredAuditLogs(now: Date = new Date()): Promise<number> {
  const cutoff = getAuditLogRetentionCutoff(now);

  const result = await pool.query(
    `DELETE FROM audit_logs WHERE timestamp < $1`,
    [cutoff]
  );

  return result.rowCount ?? 0;
}

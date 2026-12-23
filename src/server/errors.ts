/**
 * Standardized application error types and error-code mapping (Issue #63).
 *
 * Public error codes are stable strings that clients can program against.
 * Internal causes (stack traces, provider details, DB messages) are never
 * serialised to responses — they are logged server-side with the correlation ID.
 *
 * Usage:
 *   throw new AppError("GIFT_NOT_FOUND", "Gift not found", 404);
 *   throw new AppError("PAYMENT_FAILED", "Payment failed", 402, originalErr);
 */

// ─── Public error code registry ───────────────────────────────────────────────

/**
 * Stable public error code catalogue (Issue #719).
 *
 * Versioning contract:
 *   - Adding new codes is non-breaking — clients should handle unknown codes gracefully.
 *   - Removing or renaming existing codes requires a major API version bump.
 *
 * Every code here maps to a human-readable message in API responses.
 * Never remove or rename a code without bumping the major version in openapi.yaml.
 */
export const ERROR_CODES = {
  // ── Auth ──────────────────────────────────────────────────────────────────
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  SESSION_EXPIRED: "SESSION_EXPIRED",

  // ── Input ─────────────────────────────────────────────────────────────────
  VALIDATION_ERROR: "VALIDATION_ERROR",
  INVALID_PAYLOAD: "INVALID_PAYLOAD",
  NOT_FOUND: "NOT_FOUND",

  // ── Gift domain ───────────────────────────────────────────────────────────
  GIFT_NOT_FOUND: "GIFT_NOT_FOUND",
  GIFT_ALREADY_CLAIMED: "GIFT_ALREADY_CLAIMED",
  GIFT_NOT_UNLOCKED: "GIFT_NOT_UNLOCKED",
  GIFT_INVALID_STATE: "GIFT_INVALID_STATE",
  GIFT_DAILY_LIMIT: "GIFT_DAILY_LIMIT",
  GIFT_NOT_CANCELLABLE: "GIFT_NOT_CANCELLABLE",

  // ── Payment domain ────────────────────────────────────────────────────────
  PAYMENT_FAILED: "PAYMENT_FAILED",
  PAYMENT_INVALID_SIGNATURE: "PAYMENT_INVALID_SIGNATURE",
  REFUND_FAILED: "REFUND_FAILED",
  IDEMPOTENCY_CONFLICT: "IDEMPOTENCY_CONFLICT",
  RATE_SLIPPAGE: "RATE_SLIPPAGE",
  RATE_EXPIRED: "RATE_EXPIRED",

  // Verification / privacy
  VERIFICATION_FAILED: "VERIFICATION_FAILED",
  ACCOUNT_HAS_ACTIVE_GIFTS: "ACCOUNT_HAS_ACTIVE_GIFTS",

  // Infrastructure
  RATE_LIMIT_EXCEEDED: "RATE_LIMIT_EXCEEDED",
  QUERY_TIMEOUT: "QUERY_TIMEOUT",
  INTERNAL_ERROR: "INTERNAL_ERROR",
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
} as const;

/** Seconds clients should wait before retrying a QUERY_TIMEOUT (issue #704). */
export const QUERY_TIMEOUT_RETRY_AFTER_SECONDS = 10;

/** Seconds clients should wait before retrying a 503 caused by a DB outage/failover. */
export const DB_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

// ─── Application error class ──────────────────────────────────────────────────

/**
 * Structured error that carries a stable public error code, an HTTP status,
 * and optionally the original cause for server-side logging.
 *
 * The `cause` is intentionally NOT serialised into API responses.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly cause?: unknown;

  constructor(code: ErrorCode, message: string, httpStatus: number = 400, cause?: unknown) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.cause = cause;
  }

  /** Serialise to a safe public response body — no internal details. */
  toResponse(requestId?: string) {
    return {
      success: false as const,
      error: this.message,
      code: this.code,
      ...(requestId ? { requestId } : {}),
    };
  }
}

// ─── Error-to-code mapping ────────────────────────────────────────────────────

/**
 * Maps well-known error messages from services to stable public codes.
 * If no mapping is found, the original error is treated as INTERNAL_ERROR.
 */
const MESSAGE_TO_CODE: Array<{ match: RegExp; code: ErrorCode; status: number }> = [
  { match: /not yet unlocked/i, code: "GIFT_NOT_UNLOCKED", status: 409 },
  { match: /already claimed/i, code: "GIFT_ALREADY_CLAIMED", status: 409 },
  { match: /invalid.*transition/i, code: "GIFT_INVALID_STATE", status: 409 },
  { match: /daily sending limit/i, code: "GIFT_DAILY_LIMIT", status: 429 },
  { match: /gift not found/i, code: "GIFT_NOT_FOUND", status: 404 },
  { match: /rate.*expired/i, code: "RATE_EXPIRED", status: 409 },
  { match: /rate.*slippage/i, code: "RATE_SLIPPAGE", status: 409 },
  { match: /rate.?limit/i, code: "RATE_LIMIT_EXCEEDED", status: 429 },
  { match: /unauthorized/i, code: "UNAUTHORIZED", status: 401 },
  { match: /forbidden/i, code: "FORBIDDEN", status: 403 },
];

function isStatementTimeout(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  if (code === "57014") return true;
  return err instanceof Error && /canceling statement due to statement timeout/i.test(err.message);
}

export interface MappedError {
  code: ErrorCode;
  status: number;
  /** Safe public message — never contains internal details. */
  publicMessage: string;
  /** Set for 503 responses; emitted as the `Retry-After` header. */
  retryAfterSeconds?: number;
}

/**
 * Postgres/Node network error codes that mean "the database is unreachable or
 * its connection was dropped" (e.g. primary killed, failover in progress).
 * SQLSTATE class 08 (connection exception) and 57P01–57P03 (admin shutdown,
 * crash shutdown, cannot connect now) are matched by prefix/exact code below.
 */
const DB_UNAVAILABLE_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "57P01",
  "57P02",
  "57P03",
  "53300", // too_many_connections
]);

/** node-postgres client messages emitted when the pool/connection itself fails. */
const DB_UNAVAILABLE_MESSAGE =
  /timeout exceeded when trying to connect|connection terminated|client has encountered a connection error|server closed the connection/i;

function isDbUnavailableError(err: Error): boolean {
  const code = (err as Error & { code?: unknown }).code;
  if (typeof code === "string") {
    if (DB_UNAVAILABLE_ERROR_CODES.has(code) || code.startsWith("08")) return true;
  }
  return DB_UNAVAILABLE_MESSAGE.test(err.message);
}

/**
 * Maps any thrown error to a stable public code and HTTP status.
 * If the error is already an AppError, its values are returned as-is.
 * Database connectivity failures map to 503 SERVICE_UNAVAILABLE with a
 * Retry-After hint. Otherwise a generic INTERNAL_ERROR is used so no provider
 * secrets or DB internals leak.
 */
export function mapError(err: unknown): MappedError {
  if (err instanceof AppError) {
    return {
      code: err.code,
      status: err.httpStatus,
      publicMessage: err.message,
    };
  }

  // PostgreSQL query_canceled (57014) — raised when statement_timeout fires.
  if (isStatementTimeout(err)) {
    return {
      code: ERROR_CODES.QUERY_TIMEOUT,
      status: 503,
      publicMessage: "The service is busy. Please retry shortly.",
      retryAfterSeconds: QUERY_TIMEOUT_RETRY_AFTER_SECONDS,
    };
  }

  if (err instanceof Error && isDbUnavailableError(err)) {
    return {
      code: "SERVICE_UNAVAILABLE",
      status: 503,
      publicMessage: "Service temporarily unavailable. Please retry shortly.",
      retryAfterSeconds: DB_UNAVAILABLE_RETRY_AFTER_SECONDS,
    };
  }

  if (err instanceof Error) {
    for (const { match, code, status } of MESSAGE_TO_CODE) {
      if (match.test(err.message)) {
        return { code, status, publicMessage: err.message };
      }
    }
  }

  // Unknown / unexpected error — never surface internal details
  return {
    code: "INTERNAL_ERROR",
    status: 500,
    publicMessage: "An unexpected error occurred. Please try again.",
  };
}

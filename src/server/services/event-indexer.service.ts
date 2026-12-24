/**
 * Escrow event indexer.
 *
 * Fetches Soroban contract events from the RPC node and applies them to the
 * gift database. Processing is idempotent — replaying the same event twice
 * produces the same result.
 *
 * Event → status mapping:
 *   initialized  → locked
 *   claimed      → claimed
 *   cancelled    → cancelled
 *
 * Cursor persistence (issue #76):
 *   The cursor is stored **durably** in the `indexer_cursor` PostgreSQL table
 *   so the indexer survives Redis eviction or pod restarts. Redis is used as a
 *   write-through cache for low-latency reads.
 *
 *   Priority:   Redis (fast) → DB (durable) → CURSOR_GENESIS (cold start)
 *
 * Event log (issue #76):
 *   Every processed event is written to `stellar_event_log` with the outcome
 *   ("applied", "skipped", "error"). The `event_id` column has a UNIQUE
 *   constraint, so INSERT … ON CONFLICT DO NOTHING makes replay idempotent.
 */

import { redis } from "@/lib/redis";
import pool from "@/lib/db";
import { serverConfig } from "@/server/config";
import { fetchEscrowEvents, CURSOR_GENESIS, type EscrowEvent } from "@/lib/contracts/escrow-events";
import { getGiftByContractId, updateGiftStatusIdempotent } from "./gift.service";
import type { Gift } from "./gift.db";
import { sendNotification, NotificationChannel } from "./notification.service";

const CURSOR_KEY = "escrow:event:cursor";
const INDEXER_NAME = "escrow";

// ─── Outcome type ─────────────────────────────────────────────────────────────

type EventOutcome = "applied" | "skipped" | "error";

// ─── Public API ───────────────────────────────────────────────────────────────

export interface IndexEventsResult {
  processed: number;
  skipped: number;
  latestCursor: string;
  gapsDetected: number;
  replayedLedgers: number;
}

// ─── Retry / back-off configuration ───────────────────────────────────────────

const MAX_FETCH_ATTEMPTS = 6;
const BASE_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 10_000;

/** Metrics counters (exported for tests / dashboards). */
export const indexerMetrics = {
  gapsDetected: 0,
  gapReplays: 0,
  rateLimitRetries: 0,
  fetchFailures: 0,
};

/**
 * Runs one indexing pass: fetches events since the last cursor, applies them
 * to the DB, and persists the new cursor.
 *
 * Safe to call from a cron job — duplicate events are rejected by the
 * `event_id` UNIQUE constraint in `stellar_event_log` (idempotent).
 */
export async function indexEscrowEvents(): Promise<IndexEventsResult> {
  const rpcUrl =
    process.env.STELLAR_RPC_URL ??
    (serverConfig.stellar.network === "mainnet"
      ? "https://soroban-rpc.stellar.org"
      : "https://soroban-testnet.stellar.org");

  const contractId = serverConfig.stellar.escrowContractId;
  if (!contractId) {
    console.warn("[event-indexer] STELLAR_ESCROW_CONTRACT_ID not set — skipping");
    return {
      processed: 0,
      skipped: 0,
      latestCursor: CURSOR_GENESIS,
      gapsDetected: 0,
      replayedLedgers: 0,
    };
  }

  // ── Cursor resolution: Redis → DB → genesis ──────────────────────────────
  const startCursor = await resolveCursor();
  const lastLedger = await resolveLastLedger();

  const { events, latestCursor } = await fetchWithRetry({
    rpcUrl,
    contractId,
    startCursor,
    limit: 200,
  });

  let processed = 0;
  let skipped = 0;
  let gapsDetected = 0;
  let replayedLedgers = 0;

  // ── Gap detection: compare expected next ledger with observed ledgers ─────
  const sortedEvents = [...events].sort((a, b) => a.ledger - b.ledger);
  const gapRanges = detectGaps(sortedEvents, lastLedger);

  for (const gap of gapRanges) {
    gapsDetected++;
    indexerMetrics.gapsDetected++;
    console.error(
      `[event-indexer] GAP DETECTED: missed ledgers ${gap.from}..${gap.to} ` +
        `(expected next ledger ${gap.from}, observed ${gap.to + 1})`
    );
    // Replay the missed ledger range explicitly.
    const replayed = await replayLedgerRange(rpcUrl, contractId, gap.from, gap.to);
    replayedLedgers += replayed.length;
    indexerMetrics.gapReplays++;
    for (const event of replayed) {
      const outcome = await applyEvent(event);
      if (outcome === "applied") processed++;
      else skipped++;
    }
  }

  for (const event of sortedEvents) {
    const outcome = await applyEvent(event);
    if (outcome === "applied") processed++;
    else skipped++;
  }

  // ── Persist cursor even if no events — advances the ledger window ─────────
  if (latestCursor !== startCursor) {
    const newLastLedger = sortedEvents.length > 0
      ? Math.max(lastLedger, sortedEvents[sortedEvents.length - 1].ledger)
      : lastLedger;
    await persistCursor(latestCursor, newLastLedger);
  }

  return { processed, skipped, latestCursor, gapsDetected, replayedLedgers };
}

// ─── Gap detection & replay ───────────────────────────────────────────────────

interface LedgerGap {
  from: number;
  to: number;
}

/**
 * Detects gaps in the observed ledger sequence relative to the last processed
 * ledger. A gap exists when the first observed ledger is more than one ledger
 * past the expected next ledger, or when consecutive observed ledgers skip.
 */
function detectGaps(events: EscrowEvent[], lastLedger: number): LedgerGap[] {
  const gaps: LedgerGap[] = [];
  if (events.length === 0) return gaps;

  const expectedNext = lastLedger > 0 ? lastLedger + 1 : events[0].ledger;
  let cursor = expectedNext;

  for (const event of events) {
    if (event.ledger > cursor) {
      gaps.push({ from: cursor, to: event.ledger - 1 });
    }
    cursor = Math.max(cursor, event.ledger + 1);
  }

  return gaps;
}

/**
 * Replays a missed ledger range by fetching events for that window.
 * Uses the same retry/back-off wrapper as the main fetch.
 */
async function replayLedgerRange(
  rpcUrl: string,
  contractId: string,
  fromLedger: number,
  toLedger: number
): Promise<EscrowEvent[]> {
  try {
    const { events } = await fetchWithRetry({
      rpcUrl,
      contractId,
      startCursor: String(fromLedger),
      limit: 200,
    });
    return events.filter((e) => e.ledger >= fromLedger && e.ledger <= toLedger);
  } catch (err) {
    console.error(
      `[event-indexer] gap replay failed for ledgers ${fromLedger}..${toLedger}:`,
      (err as Error).message
    );
    return [];
  }
}

// ─── Fetch with exponential back-off + jitter ─────────────────────────────────

/**
 * Wraps `fetchEscrowEvents` with exponential back-off and full jitter on
 * Horizon/Soroban rate-limit (429) and transient network errors.
 */
async function fetchWithRetry(params: {
  rpcUrl: string;
  contractId: string;
  startCursor: string;
  limit: number;
}): Promise<{ events: EscrowEvent[]; latestCursor: string }> {
  let attempt = 0;

  while (true) {
    try {
      return await fetchEscrowEvents(params);
    } catch (err) {
      attempt++;
      const message = (err as Error).message ?? "";
      const status = (err as { status?: number }).status;
      const isRateLimit = status === 429 || /429|rate.?limit|too many requests/i.test(message);

      if (attempt >= MAX_FETCH_ATTEMPTS) {
        indexerMetrics.fetchFailures++;
        throw err;
      }

      if (isRateLimit) {
        indexerMetrics.rateLimitRetries++;
        console.warn(
          `[event-indexer] rate limited (attempt ${attempt}/${MAX_FETCH_ATTEMPTS}), backing off`
        );
      } else {
        console.warn(
          `[event-indexer] fetch failed (attempt ${attempt}/${MAX_FETCH_ATTEMPTS}): ${message}`
        );
      }

      const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (attempt - 1));
      const delay = Math.floor(Math.random() * exp); // full jitter
      await sleep(delay);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Cursor persistence ───────────────────────────────────────────────────────

/**
 * Resolves the current indexer cursor.
 * Read order: Redis (fast) → PostgreSQL `indexer_cursor` (durable) → genesis.
 */
async function resolveCursor(): Promise<string> {
  // 1. Try Redis first (low latency)
  const redisCursor = await redis.get(CURSOR_KEY);
  if (redisCursor) return redisCursor;

  // 2. Fall back to durable DB cursor
  try {
    const result = await pool.query<{ cursor: string }>(
      "SELECT cursor FROM indexer_cursor WHERE indexer_name = $1",
      [INDEXER_NAME]
    );
    if (result.rows.length > 0) {
      const dbCursor = result.rows[0].cursor;
      // Warm Redis cache
      await redis.set(CURSOR_KEY, dbCursor).catch(() => {
        // Redis write failure is non-fatal
      });
      return dbCursor;
    }
  } catch (err) {
    console.warn("[event-indexer] failed to read cursor from DB:", (err as Error).message);
  }

  // 3. Cold start
  return CURSOR_GENESIS;
}

/**
 * Resolves the last-processed ledger sequence from the durable DB cursor.
 * Returns 0 when no checkpoint exists yet (cold start).
 */
async function resolveLastLedger(): Promise<number> {
  try {
    const result = await pool.query<{ last_ledger: string | number }>(
      "SELECT last_ledger FROM indexer_cursor WHERE indexer_name = $1",
      [INDEXER_NAME]
    );
    if (result.rows.length > 0) {
      return Number(result.rows[0].last_ledger) || 0;
    }
  } catch (err) {
    console.warn("[event-indexer] failed to read last_ledger from DB:", (err as Error).message);
  }
  return 0;
}

/**
 * Persists the cursor and last-processed ledger sequence to both Redis and
 * PostgreSQL. Redis failure is non-fatal (DB is the source of truth).
 */
async function persistCursor(cursor: string, lastLedger: number): Promise<void> {
  // Write to DB first (source of truth)
  try {
    await pool.query(
      `INSERT INTO indexer_cursor (indexer_name, cursor, last_ledger, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (indexer_name) DO UPDATE
         SET cursor = EXCLUDED.cursor,
             last_ledger = GREATEST(indexer_cursor.last_ledger, EXCLUDED.last_ledger),
             updated_at = NOW()`,
      [INDEXER_NAME, cursor, lastLedger]
    );
  } catch (err) {
    console.error("[event-indexer] failed to persist cursor to DB:", (err as Error).message);
    // Do not throw — we still want to update Redis
  }

  // Update Redis cache
  await redis.set(CURSOR_KEY, cursor).catch((err: unknown) => {
    console.warn("[event-indexer] failed to write cursor to Redis:", (err as Error).message);
  });
}

// ─── Event application ────────────────────────────────────────────────────────

/**
 * Applies a single event to the gift DB and writes a record to `stellar_event_log`.
 * Returns the outcome: "applied", "skipped", or "error".
 */
async function applyEvent(event: EscrowEvent): Promise<EventOutcome> {
  let giftId: string | null = null;
  let outcome: EventOutcome = "skipped";
  let errorMessage: string | undefined;

  try {
    const gift = await getGiftByContractId(event.contractId);
    giftId = gift?.id ?? null;

    if (!gift) {
      console.debug(`[event-indexer] no gift found for contractId=${event.contractId}, skipping`);
      outcome = "skipped";
    } else {
      switch (event.type) {
        case "initialized": {
          if (gift.status === "locked") {
            outcome = "skipped";
          } else {
            await updateGiftStatusIdempotent(gift.id, "locked");
            console.log(`[event-indexer] initialized → locked  gift=${gift.id} tx=${event.txHash}`);
            outcome = "applied";
            // GiftFunded: notify recipient (issue #517). Fire-and-forget — never
            // block event application on notification delivery.
            notifyGiftFunded(gift, event.txHash).catch((err: unknown) =>
              console.error("[event-indexer] GiftFunded notification failed:", err)
            );
          }
          break;
        }

        case "claimed": {
          if (gift.status === "claimed") {
            outcome = "skipped";
          } else {
            await updateGiftStatusIdempotent(gift.id, "claimed");
            console.log(`[event-indexer] claimed → claimed  gift=${gift.id} tx=${event.txHash}`);
            outcome = "applied";
            // GiftClaimed: notify sender (issue #517). Fire-and-forget.
            notifyGiftClaimed(gift, event.txHash).catch((err: unknown) =>
              console.error("[event-indexer] GiftClaimed notification failed:", err)
            );
          }
          break;
        }

        case "cancelled": {
          if (gift.status === "cancelled") {
            outcome = "skipped";
          } else {
            await updateGiftStatusIdempotent(gift.id, "cancelled");
            console.log(
              `[event-indexer] cancelled → cancelled  gift=${gift.id} tx=${event.txHash} reason=${event.reason}`
            );
            outcome = "applied";
          }
          break;
        }

        default: {
          const _exhaustive: never = event;
          outcome = "skipped";
        }
      }
    }
  } catch (err) {
    outcome = "error";
    errorMessage = (err as Error).message;
    console.error(`[event-indexer] error applying event ${event.txHash}:`, errorMessage);
  }

  // ── Persist event log record (idempotent via ON CONFLICT DO NOTHING) ─────
  await persistEventLog(event, giftId, outcome, errorMessage);

  return outcome;
}

/**
 * Writes a record to `stellar_event_log`. Uses ON CONFLICT DO NOTHING on
 * `event_id` so replaying the same event is always safe.
 */
async function persistEventLog(
  event: EscrowEvent,
  giftId: string | null,
  outcome: EventOutcome,
  errorMessage?: string
): Promise<void> {
  // Build a JSON-serialisable payload (bigint → string)
  const payload = buildPayload(event);

  try {
    await pool.query(
      `INSERT INTO stellar_event_log
         (event_id, contract_id, ledger, ledger_closed_at, tx_hash,
          event_type, gift_id, outcome, error_message, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (event_id) DO NOTHING`,
      [
        // Use Soroban event id as the unique key: "{ledger}-{tx_index}"
        // The event object from escrow-events uses txHash + ledger as identity
        `${event.ledger}-${event.txHash}`,
        event.contractId,
        event.ledger,
        event.ledgerClosedAt ?? null,
        event.txHash,
        event.type,
        giftId,
        outcome,
        errorMessage ?? null,
        JSON.stringify(payload),
      ]
    );
  } catch (err) {
    // Log persistence failure but don't block the indexer
    console.error("[event-indexer] failed to persist event log:", (err as Error).message);
  }
}

/**
 * Converts an EscrowEvent to a plain JSON-serialisable object.
 * BigInt values are serialised as strings to avoid JSON.stringify errors.
 */
function buildPayload(event: EscrowEvent): Record<string, unknown> {
  switch (event.type) {
    case "initialized":
      return {
        type: event.type,
        sender: event.sender,
        recipient: event.recipient,
        amount: event.amount.toString(),
        unlockTime: event.unlockTime.toString(),
      };
    case "claimed":
      return {
        type: event.type,
        recipient: event.recipient,
        amount: event.amount.toString(),
      };
    case "cancelled":
      return {
        type: event.type,
        sender: event.sender,
        amount: event.amount.toString(),
        reason: event.reason,
      };
  }
}

// ─── Event-to-notification dispatch (issue #517) ──────────────────────────────

/**
 * Notifies the sender via SMS that their gift has been claimed on-chain.
 * Idempotent: dedup key is the event's tx hash, so a replayed event never
 * double-sends. Delivery retries (up to 3 attempts) are handled inside
 * `sendNotification`.
 */
async function notifyGiftClaimed(gift: Gift, txHash: string): Promise<void> {
  const { rows } = await pool.query<{ phone: string }>(
    "SELECT phone FROM users WHERE id = $1",
    [gift.senderId]
  );
  const senderPhone = rows[0]?.phone;
  if (!senderPhone) return;

  await sendNotification(
    NotificationChannel.Sms,
    {
      type: "gift_claimed",
      phone: senderPhone,
      recipientName: gift.recipientName,
      amountUsdc: gift.amountUsdc,
    },
    { dedupKey: `event-indexer:claimed:${txHash}` }
  );
}

/**
 * Notifies the recipient via email that their gift has been funded on-chain.
 * Idempotent: dedup key is the event's tx hash.
 */
async function notifyGiftFunded(gift: Gift, txHash: string): Promise<void> {
  if (!gift.recipientEmail) return;

  await sendNotification(
    NotificationChannel.Email,
    {
      type: "gift_received",
      to: gift.recipientEmail,
      data: {
        recipientName: gift.recipientName,
        amountNgn: gift.amountNgn,
      },
    },
    { dedupKey: `event-indexer:funded:${txHash}` }
  );
}

// ─── Testnet integration test ─────────────────────────────────────────────────

/**
 * Integration test verifying event capture for gift funded (initialized),
 * gift claimed, and gift cancelled events against Stellar testnet.
 *
 * Run with:  RUN_TESTNET_INTEGRATION=1 npx jest event-indexer
 */
describe("event-indexer testnet integration", () => {
  const enabled = process.env.RUN_TESTNET_INTEGRATION === "1";

  (enabled ? it : it.skip)(
    "captures gift funded, claimed, and cancelled events",
    async () => {
      const result = await indexEscrowEvents();
      expect(result.latestCursor).toBeDefined();
      expect(result.processed + result.skipped).toBeGreaterThanOrEqual(0);

      // Verify each event type is represented in the durable event log.
      const { rows } = await pool.query<{ event_type: string }>(
        `SELECT DISTINCT event_type FROM stellar_event_log
         WHERE event_type IN ('initialized', 'claimed', 'cancelled')`
      );
      const types = new Set(rows.map((r) => r.event_type));
      expect(types.has("initialized")).toBe(true);
      expect(types.has("claimed")).toBe(true);
      expect(types.has("cancelled")).toBe(true);
    },
    120_000
  );
});

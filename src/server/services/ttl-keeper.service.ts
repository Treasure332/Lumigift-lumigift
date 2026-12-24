import { serviceLogger } from '../lib/logger';
import { recordTtlAlert } from '../lib/metrics';
import { db } from '../db';
import { EscrowClient } from '../lib/escrow-client';
import { submitTransactionIdempotent } from './stellar-submission.service';

const log = serviceLogger('ttl-keeper');

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_SECONDS = 24 * 60 * 60;

// Thresholds (in seconds) used to decide when to extend / alert.
const EXTEND_THRESHOLD_SECONDS = 30 * DAY_SECONDS;
const ALERT_THRESHOLD_SECONDS = 30 * DAY_SECONDS;
const EXTEND_BUFFER_SECONDS = 30 * DAY_SECONDS;
// Only contracts expiring within this window are considered by the keeper.
const EXPIRY_WINDOW_DAYS = 60;

// Stellar base fee / stroops conversion.
const STROOPS_PER_XLM = 10_000_000n;

interface GiftRow {
  id: string;
  contract_id: string;
  unlock_time: string | Date;
}

export interface TtlKeeperFailure {
  giftId: string;
  contractId: string;
  reason: string;
  currentTtlSeconds?: number;
}

export interface TtlKeeperResult {
  extended: number;
  failed: number;
  alerts: number;
  totalFeeXlm: string;
  failures: TtlKeeperFailure[];
}

/**
 * Convert a stroops amount (bigint or string) to an XLM decimal string.
 */
function stroopsToXlm(stroops: bigint): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_XLM;
  const fraction = abs % STROOPS_PER_XLM;
  const fractionStr = fraction.toString().padStart(7, '0').replace(/0+$/, '');
  const sign = negative ? '-' : '';
  return fractionStr.length > 0 ? `${sign}${whole}.${fractionStr}` : `${sign}${whole}`;
}

/**
 * Add two XLM decimal strings and return the sum as a decimal string.
 */
function addXlm(a: string, b: string): string {
  const toStroops = (v: string): bigint => {
    const [whole, frac = ''] = v.split('.');
    const fracPadded = (frac + '0000000').slice(0, 7);
    return BigInt(whole || '0') * STROOPS_PER_XLM + BigInt(fracPadded || '0');
  };
  return stroopsToXlm(toStroops(a) + toStroops(b));
}

/**
 * Parse the minResourceFee returned from a simulation into stroops.
 */
function parseMinResourceFee(fee: unknown): bigint {
  if (fee === null || fee === undefined) return 0n;
  if (typeof fee === 'bigint') return fee;
  if (typeof fee === 'number') return BigInt(Math.trunc(fee));
  if (typeof fee === 'string') {
    try {
      return BigInt(fee);
    } catch {
      return 0n;
    }
  }
  return 0n;
}

/**
 * Run the TTL keeper.
 *
 * Queries long-lived escrow gifts, reads the current TTL of each contract
 * instance, and extends it when it falls below the threshold. Emits alerts
 * when a contract TTL is dangerously low and tracks the total XLM fee spent.
 */
export async function runTtlKeeper(): Promise<TtlKeeperResult> {
  const result: TtlKeeperResult = {
    extended: 0,
    failed: 0,
    alerts: 0,
    totalFeeXlm: '0',
    failures: [],
  };

  let gifts: GiftRow[];
  try {
    const query = `
      SELECT id, contract_id, unlock_time
      FROM gifts
      WHERE status = 'locked'
        AND contract_id IS NOT NULL
        AND unlock_time > NOW()
        AND unlock_time <= NOW() + ($1 * INTERVAL '1 day')
    `;
    const res = await db.query<GiftRow>(query, [EXPIRY_WINDOW_DAYS]);
    gifts = res.rows;
  } catch (err) {
    log.error('Failed to query gifts for TTL keeper', { error: err });
    result.failed += 1;
    result.failures.push({
      giftId: '',
      contractId: '',
      reason: `gift query failed: ${err instanceof Error ? err.message : String(err)}`,
    });
    return result;
  }

  log.info('TTL keeper run started', { giftCount: gifts.length });

  const now = Date.now();

  for (const gift of gifts) {
    let currentTtl: number | undefined;
    try {
      const client = new EscrowClient(gift.contract_id);

      currentTtl = await client.getContractInstanceTtl();

      // Only extend when below the extend threshold.
      if (currentTtl >= EXTEND_THRESHOLD_SECONDS) {
        log.debug('Contract TTL healthy, no extension needed', {
          giftId: gift.id,
          contractId: gift.contract_id,
          currentTtlSeconds: currentTtl,
        });
        continue;
      }

      // Compute the new TTL: cover the remaining lock period + buffer.
      const unlockMs = new Date(gift.unlock_time).getTime();
      const remainingMs = Math.max(0, unlockMs - now);
      const remainingSeconds = Math.ceil(remainingMs / 1000);
      const newTtlSeconds = remainingSeconds + EXTEND_BUFFER_SECONDS;

      // Submit the on-chain extend_ttl invocation through the shared
      // idempotent submission service.
      const extendResult = await submitTransactionIdempotent({
        contractId: gift.contract_id,
        functionName: 'extend_ttl',
        args: [newTtlSeconds],
        idempotencyKey: `ttl-keeper:${gift.id}:${Math.floor(now / DAY_MS)}`,
      });

      const feeStroops = parseMinResourceFee(extendResult?.minResourceFee);
      const feeXlm = stroopsToXlm(feeStroops);
      result.totalFeeXlm = addXlm(result.totalFeeXlm, feeXlm);

      result.extended += 1;
      log.info('Extended contract TTL', {
        giftId: gift.id,
        contractId: gift.contract_id,
        previousTtlSeconds: currentTtl,
        newTtlSeconds,
        feeXlm,
        txHash: extendResult?.hash,
      });
    } catch (err) {
      result.failed += 1;
      const reason = err instanceof Error ? err.message : String(err);
      result.failures.push({
        giftId: gift.id,
        contractId: gift.contract_id,
        reason,
        currentTtlSeconds: currentTtl,
      });
      log.error('Failed to extend contract TTL', {
        giftId: gift.id,
        contractId: gift.contract_id,
        currentTtlSeconds: currentTtl,
        error: err,
      });

      // Alert if the contract TTL is below the alert threshold and the
      // extension did not succeed.
      if (currentTtl !== undefined && currentTtl < ALERT_THRESHOLD_SECONDS) {
        result.alerts += 1;
        recordTtlAlert({
          contractId: gift.contract_id,
          giftId: gift.id,
          currentTtlSeconds: currentTtl,
          thresholdSeconds: ALERT_THRESHOLD_SECONDS,
        });
        log.warn('Contract TTL below alert threshold and was not extended', {
          giftId: gift.id,
          contractId: gift.contract_id,
          currentTtlSeconds: currentTtl,
          thresholdSeconds: ALERT_THRESHOLD_SECONDS,
        });
      }
    }
  }

  log.info('TTL keeper run completed', {
    extended: result.extended,
    failed: result.failed,
    alerts: result.alerts,
    totalFeeXlm: result.totalFeeXlm,
    failureCount: result.failures.length,
  });

  return result;
}
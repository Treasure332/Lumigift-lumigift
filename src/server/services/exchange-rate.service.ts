import { getRedisClient } from "@/lib/redis";
import { serverConfig } from "@/server/config";
import { incrementFunnelCounter } from "@/lib/metrics";

// ─── Constants ────────────────────────────────────────────────────────────────

const CACHE_KEY = "rate:NGN:USDC";
/** Primary cache TTL — rate is "fresh" for 5 minutes. */
const CACHE_TTL_SEC = 300; // 5 minutes
/** Stale cache is written alongside the primary key and has a longer TTL. */
const STALE_CACHE_TTL_SEC = 3600; // 1 hour
/** Default hard ceiling: reject any stale rate older than 30 minutes. */
const DEFAULT_MAX_STALE_AGE_SEC = 1800; // 30 minutes
/** Key that stores the Unix timestamp when the stale value was written. */
const STALE_TIMESTAMP_KEY = `${CACHE_KEY}:stale:ts`;
/** Locked rate per-gift TTL. */
const LOCKED_RATE_TTL_SEC = 300; // 5 minutes
/** Max tolerated slippage between lock time and claim time. */
const MAX_SLIPPAGE_PERCENT = 1;
/** How long fallback may be used before an operational alert fires. */
const FALLBACK_ALERT_AFTER_MS = 2 * 60_000; // 2 minutes

/**
 * Reads the staleness threshold from `EXCHANGE_RATE_MAX_STALE_SECONDS`,
 * falling back to 30 minutes when unset or invalid.
 */
function getMaxStaleAgeSec(): number {
  const raw = process.env.EXCHANGE_RATE_MAX_STALE_SECONDS;
  if (raw === undefined || raw === "") return DEFAULT_MAX_STALE_AGE_SEC;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MAX_STALE_AGE_SEC;
  return parsed;
}

/** Fetch timeout for each Horizon request (5 s). */
const FETCH_TIMEOUT_MS = 5_000;
/** Maximum number of retry attempts after the initial try (total 3 attempts). */
const MAX_RETRIES = 2;
/** Base delay for exponential backoff. */
const RETRY_BASE_DELAY_MS = 200;

// ─── Circuit breaker (Horizon) ────────────────────────────────────────────────

/** Consecutive failures within the window before the circuit opens. */
const CIRCUIT_FAILURE_THRESHOLD = 5;
/** Window within which failures must occur to count toward the threshold. */
const CIRCUIT_FAILURE_WINDOW_MS = 60_000; // 60 s
/** Cool-down before the circuit moves from OPEN to HALF_OPEN (retry probe). */
const CIRCUIT_COOLDOWN_MS = 30_000; // 30 s
/** How long the circuit may stay OPEN before an operational alert fires. */
const CIRCUIT_ALERT_AFTER_MS = 5 * 60_000; // 5 minutes

type CircuitState = "closed" | "open" | "half_open";

interface CircuitBreakerState {
  state: CircuitState;
  failureTimestamps: number[];
  openedAt: number | null;
  alertFired: boolean;
}

const horizonCircuit: CircuitBreakerState = {
  state: "closed",
  failureTimestamps: [],
  openedAt: null,
  alertFired: false,
};

/** Exposed for metrics/tests: current circuit breaker state. */
export function getCircuitState(): CircuitState {
  maybeTransitionToHalfOpen();
  return horizonCircuit.state;
}

function maybeTransitionToHalfOpen(): void {
  if (
    horizonCircuit.state === "open" &&
    horizonCircuit.openedAt !== null &&
    Date.now() - horizonCircuit.openedAt >= CIRCUIT_COOLDOWN_MS
  ) {
    horizonCircuit.state = "half_open";
    console.warn("[exchange-rate] circuit breaker half-open — probing Horizon");
  }
}

function recordCircuitFailure(): void {
  const now = Date.now();
  horizonCircuit.failureTimestamps = horizonCircuit.failureTimestamps.filter(
    (ts) => now - ts <= CIRCUIT_FAILURE_WINDOW_MS
  );
  horizonCircuit.failureTimestamps.push(now);

  if (
    horizonCircuit.state !== "open" &&
    horizonCircuit.failureTimestamps.length >= CIRCUIT_FAILURE_THRESHOLD
  ) {
    horizonCircuit.state = "open";
    horizonCircuit.openedAt = now;
    horizonCircuit.alertFired = false;
    incrementCircuitMetric("open");
    console.error("[exchange-rate] circuit breaker OPEN — Horizon failing repeatedly", {
      failures: horizonCircuit.failureTimestamps.length,
    });
  } else if (horizonCircuit.state === "half_open") {
    // Probe failed — re-open and reset the cool-down timer.
    horizonCircuit.state = "open";
    horizonCircuit.openedAt = now;
    incrementCircuitMetric("open");
  }

  maybeAlertIfStuckOpen();
}

function recordCircuitSuccess(): void {
  if (horizonCircuit.state !== "closed") {
    incrementCircuitMetric("close");
  }
  horizonCircuit.state = "closed";
  horizonCircuit.failureTimestamps = [];
  horizonCircuit.openedAt = null;
  horizonCircuit.alertFired = false;
}

function maybeAlertIfStuckOpen(): void {
  if (
    horizonCircuit.state === "open" &&
    horizonCircuit.openedAt !== null &&
    !horizonCircuit.alertFired &&
    Date.now() - horizonCircuit.openedAt >= CIRCUIT_ALERT_AFTER_MS
  ) {
    horizonCircuit.alertFired = true;
    console.error(
      "[exchange-rate] ALERT: Horizon circuit breaker has been OPEN for over 5 minutes",
      { openedAt: new Date(horizonCircuit.openedAt).toISOString() }
    );
  }
}

/** Best-effort metric counter increment; swallows errors so the breaker never throws. */
function incrementCircuitMetric(event: "open" | "close"): void {
  try {
    incrementFunnelCounter?.(`exchange_rate_circuit_${event}`);
  } catch {
    // never let a metrics hiccup block the breaker
  }
}

// ─── Errors ───────────────────────────────────────────────────────────────────

/** Thrown when a rate is stale beyond the configured maximum age policy. */
export class StaleRateError extends Error {
  readonly code = "STALE_RATE_EXCEEDED";
  /** HTTP status callers should map this error to. */
  readonly status = 503;
  constructor(ageSeconds: number, maxAgeSeconds: number = getMaxStaleAgeSec()) {
    super(
      `Exchange rate is stale by ${ageSeconds}s, which exceeds the ${maxAgeSeconds}s policy. ` +
        `Action: check Horizon and fallback provider connectivity.`
    );
    this.name = "StaleRateError";
  }
}

/** Thrown when no usable rate exists at all (no cache and all providers failed). */
export class RateUnavailableError extends Error {
  readonly code = "RATE_UNAVAILABLE";
  /** HTTP status callers should map this error to. */
  readonly status = 503;
  constructor(message = "Exchange rate is unavailable: no cached rate and all providers failed.") {
    super(message);
    this.name = "RateUnavailableError";
  }
}

/** Thrown when a currency conversion cannot be performed. */
export class ConversionError extends Error {
  readonly code = "CONVERSION_FAILED";
  constructor(message: string, public readonly context?: Record<string, unknown>) {
    super(message);
    this.name = "ConversionError";
  }
}

// ─── Types ────────────────────────────────────────────────────────────────────

/** Shape returned by {@link getExchangeRate}. */
export interface ExchangeRateResult {
  ngnPerUsdc: number;
  stale: boolean;
  source: "cache" | "horizon" | "fallback-provider" | "fallback";
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Wraps a fetch call with an AbortController-based timeout.
 * @param url - URL to fetch.
 * @param timeoutMs - Abort after this many milliseconds.
 */
async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      // Bypass Next.js cache so we always go to the network
      next: { revalidate: 0 },
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs `fn` up to `maxRetries + 1` times with exponential backoff.
 * Only retries on transient errors; surfaces the last error on exhaustion.
 */
async function withRetry<T>(fn: () => Promise<T>, maxRetries: number, baseDelayMs: number): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError;
}

// ─── Providers ────────────────────────────────────────────────────────────────

/**
 * Primary provider: Stellar Horizon order book.
 * Fetches the first ask price for XLM/USDC (used as a proxy; replace with a
 * real NGN/USDC feed when available).
 */
async function fetchFromHorizon(): Promise<number> {
  const url =
    `${serverConfig.stellar.horizonUrl}/order_book` +
    `?selling_asset_type=native` +
    `&buying_asset_type=credit_alphanum4` +
    `&buying_asset_code=${serverConfig.usdc.assetCode}` +
    `&buying_asset_issuer=${serverConfig.usdc.issuer}` +
    `&limit=1`;

  const res = await fetchWithTimeout(url, FETCH_TIMEOUT_MS);
  if (!res.ok) throw new Error(`Horizon responded ${res.status}`);
  const data = await res.json();
  const price = parseFloat(data?.asks?.[0]?.price ?? "0");
  if (!price) throw new Error("No asks in Horizon order book");
  return price;
}

/**
 * Fallback provider: Coingecko public price API.
 * Returns approximate NGN/USDC rate. No API key required for low-frequency use.
 */
async function fetchFromFallbackProvider(): Promise<number> {
  // Coingecko: price of usd-coin in ngn
  const url =
    "https://api.coingecko.com/api/v3/simple/price?ids=usd-coin&vs_currencies=ngn";

  const res = await fetchWithTimeout(url, FETCH_TIMEOUT_MS);
  if (!res.ok) throw new Error(`Coingecko responded ${res.status}`);
  const data = await res.json();
  const price = data?.["usd-coin"]?.ngn;
  if (!price || typeof price !== "number" || price <= 0) {
    throw new Error("Coingecko returned no NGN price for USDC");
  }
  return price;
}

/**
 * Attempts to fetch a rate from a provider with bounded retries.
 * @param providerFn - A function that returns a fresh rate.
 */
async function fetchWithRetry(providerFn: () => Promise<number>): Promise<number> {
  return withRetry(providerFn, MAX_RETRIES, RETRY_BASE_DELAY_MS);
}

// ─── Stale cache helpers ──────────────────────────────────────────────────────

/**
 * Persists a fresh rate alongside a stale-fallback copy that survives the
 * primary TTL and a timestamp for age enforcement.
 */
async function cacheRate(redis: Awaited<ReturnType<typeof getRedisClient>>, rate: number): Promise<void> {
  await redis.setEx(CACHE_KEY, CACHE_TTL_SEC, String(rate));
  await redis.setEx(`${CACHE_KEY}:stale`, STALE_CACHE_TTL_SEC, String(rate));
  await redis.setEx(STALE_TIMESTAMP_KEY, STALE_CACHE_TTL_SEC, String(Math.floor(Date.now() / 1000)));
}

/**
 * Reads the stale cache and enforces the configurable staleness policy.
 * Returns the stale rate if within policy, throws {@link StaleRateError} if too old,
 * or returns null if no stale entry exists.
 */
async function getValidStaleRate(
  redis: Awaited<ReturnType<typeof getRedisClient>>
): Promise<number | null> {
  const [staleStr, tsStr] = await Promise.all([
    redis.get(`${CACHE_KEY}:stale`),
    redis.get(STALE_TIMESTAMP_KEY),
  ]);

  if (!staleStr) return null;

  const maxStaleAgeSec = getMaxStaleAgeSec();

  if (tsStr) {
    const writtenAt = parseInt(tsStr, 10);
    const ageSeconds = Math.floor(Date.now() / 1000) - writtenAt;
    if (ageSeconds > maxStaleAgeSec) {
      throw new StaleRateError(ageSeconds, maxStaleAgeSec);
    }
  }

  return parseFloat(staleStr);
}

// ─── Fallback alerting ────────────────────────────────────────────────────────

/** Timestamp (ms) when the current consecutive fallback streak began, or null. */
let fallbackStartedAt: number | null = null;
/** Whether the alert has already fired for the current fallback streak. */
let fallbackAlertFired = false;

/**
 * Records that a stale/fallback rate was served and fires an alert once
 * fallback has been used continuously for more than 2 minutes.
 */
function recordFallbackUsage(): void {
  const now = Date.now();
  if (fallbackStartedAt === null) {
    fallbackStartedAt = now;
    fallbackAlertFired = false;
    return;
  }
  if (!fallbackAlertFired && now - fallbackStartedAt >= FALLBACK_ALERT_AFTER_MS) {
    fallbackAlertFired = true;
    console.error(
      "[exchange-rate] ALERT: serving stale/fallback exchange rate for over 2 minutes",
      { fallbackStartedAt: new Date(fallbackStartedAt).toISOString() }
    );
    try {
      incrementFunnelCounter?.("exchange_rate_fallback_alert");
    } catch {
      // never let a metrics hiccup block the request
    }
  }
}

/** Resets the fallback streak after a fresh rate is obtained. */
function recordFreshRate(): void {
  fallbackStartedAt = null;
  fallbackAlertFired = false;
}

/** Exposed for tests: resets fallback alert tracking state. */
export function resetFallbackAlertState(): void {
  fallbackStartedAt = null;
  fallbackAlertFired = false;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Returns the NGN/USDC exchange rate using a multi-layer resilience strategy:
 *
 * 1. **Cache hit** — fresh rate from Redis (TTL 5 min), returned immediately.
 * 2. **Horizon** — up to 3 attempts with exponential backoff and a 5 s timeout.
 * 3. **Fallback provider** — Coingecko, same retry policy, if Horizon fails.
 * 4. **Stale cache** — last known good rate, subject to the configurable
 *    `EXCHANGE_RATE_MAX_STALE_SECONDS` age limit (default 30 minutes).
 *
 * @throws {StaleRateError} If the only available rate is stale beyond the policy.
 * @throws {RateUnavailableError} If no cached rate exists and all providers fail.
 * @returns An {@link ExchangeRateResult} with the rate, staleness flag, and source.
 */
export async function getExchangeRate(): Promise<ExchangeRateResult> {
  const redis = await getRedisClient();

  // ── 1. Cache hit ──────────────────────────────────────────────────────────
  const cached = await redis.get(CACHE_KEY);
  if (cached) {
    console.log("[exchange-rate] cache hit", { key: CACHE_KEY });
    recordFreshRate();
    return { ngnPerUsdc: parseFloat(cached), stale: false, source: "cache" };
  }

  console.log("[exchange-rate] cache miss — fetching fresh rate");

  // ── 2. Primary provider: Horizon (guarded by circuit breaker) ────────────
  maybeTransitionToHalfOpen();
  if (horizonCircuit.state === "open") {
    console.warn("[exchange-rate] circuit OPEN — skipping Horizon, serving stale rate");
    maybeAlertIfStuckOpen();
    const staleRate = await getValidStaleRate(redis);
    if (staleRate !== null) {
      recordFallbackUsage();
      return { ngnPerUsdc: staleRate, stale: true, source: "cache" };
    }
    // No stale rate available even with the circuit open — fall through to
    // the fallback provider below.
  } else {
    try {
      const rate = await fetchWithRetry(fetchFromHorizon);
      recordCircuitSuccess();
      recordFreshRate();
      await cacheRate(redis, rate);
      console.log("[exchange-rate] fetched from Horizon", { rate });
      return { ngnPerUsdc: rate, stale: false, source: "horizon" };
    } catch (horizonErr) {
      recordCircuitFailure();
      console.error("[exchange-rate] Horizon failed (all retries exhausted)", horizonErr);
    }
  }

  // ── 3. Fallback provider: Coingecko ───────────────────────────────────────
  try {
    const rate = await fetchWithRetry(fetchFromFallbackProvider);
    recordFreshRate();
    await cacheRate(redis, rate);
    console.log("[exchange-rate] fetched from fallback provider (Coingecko)", { rate });
    return { ngnPerUsdc: rate, stale: false, source: "fallback-provider" };
  } catch (fallbackErr) {
    console.error("[exchange-rate] fallback provider failed (all retries exhausted)", fallbackErr);
  }

  // ── 4. Stale cache (with age enforcement) ────────────────────────────────
  // getValidStaleRate throws StaleRateError if the entry is too old — let it
  // propagate so callers know the rate cannot be trusted.
  const staleRate = await getValidStaleRate(redis);
  if (staleRate !== null) {
    console.warn("[exchange-rate] serving stale rate", { rate: staleRate });
    recordFallbackUsage();
    return { ngnPerUsdc: staleRate, stale: true, source: "cache" };
  }

  // ── 5. No usable rate at all ──────────────────────────────────────────────
  console.error("[exchange-rate] no cached rate available and all providers failed");
  throw new RateUnavailableError();
}

/**
 * Locks the current exchange rate for a gift, storing it in Redis for 5 minutes.
 * Call this at payment initiation time so slippage can be validated at claim time.
 *
 * @param giftId - The gift UUID to associate the locked rate with.
 * @returns The locked rate and its expiry Unix timestamp.
 * @throws {ConversionError} If a valid rate cannot be obtained.
 */
export async function lockExchangeRate(
  giftId: string
): Promise<{ lockedRate: number; expiresAt: number }> {
  let rateResult: ExchangeRateResult;
  try {
    rateResult = await getExchangeRate();
  } catch (err) {
    // Preserve 503-mapped errors so callers can respond with 503 Service Unavailable.
    if (err instanceof StaleRateError || err instanceof RateUnavailableError) {
      throw err;
    }
    throw new ConversionError(
      `Cannot lock exchange rate for gift ${giftId}: rate is unavailable. ` +
        `Cause: ${err instanceof Error ? err.message : String(err)}`,
      { giftId, cause: String(err) }
    );
  }

  const redis = await getRedisClient();
  const expiresAt = Math.floor(Date.now() / 1000) + LOCKED_RATE_TTL_SEC;
  await redis.setEx(`rate:locked:${giftId}`, LOCKED_RATE_TTL_SEC, String(rateResult.ngnPerUsdc));
  return { lockedRate: rateResult.ngnPerUsdc, expiresAt };
}

/**
 * Validates that the current rate has not deviated more than MAX_SLIPPAGE_PERCENT
 * from the rate locked at payment initiation.
 *
 * @param giftId - The gift UUID whose locked rate to compare against.
 * @returns `{ valid: true }` if within tolerance, or `{ valid: false, reason }` otherwise.
 */
export async function validateSlippage(
  giftId: string
): Promise<{ valid: boolean; reason?: string }> {
  const redis = await getRedisClient();
  const lockedStr = await redis.get(`rate:locked:${giftId}`);

  if (!lockedStr) {
    return { valid: false, reason: "rate_expired" };
  }

  const lockedRate = parseFloat(lockedStr);

  let currentRate: number;
  try {
    const result = await getExchangeRate();
    currentRate = result.ngnPerUsdc;
  } catch (err) {
    return {
      valid: false,
      reason: `rate_unavailable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const deviation = (Math.abs(currentRate - lockedRate) / lockedRate) * 100;

  if (deviation > MAX_SLIPPAGE_PERCENT) {
    return {
      valid: false,
      reason: `rate_deviated: locked=${lockedRate}, current=${currentRate}, deviation=${deviation.toFixed(2)}%`,
    };
  }

  return { valid: true };
}

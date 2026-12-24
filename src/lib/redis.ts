import { createClient, createSentinel, createCluster } from "redis";
import { serverConfig } from "@/server/config";

type RedisClient = ReturnType<typeof createClient>;

let client: RedisClient | null = null;
let connecting: Promise<RedisClient> | null = null;

/**
 * Builds a Redis client based on the configured high-availability topology.
 *
 * - When `REDIS_SENTINELS` is set, a Sentinel-backed client is created using
 *   `REDIS_SENTINEL_NAME` (default `mymaster`) so the primary is discovered and
 *   failover is handled automatically.
 * - When `REDIS_CLUSTER_NODES` is set, a cluster client is created.
 * - Otherwise a plain single-node client is created from `REDIS_URL`.
 */
function createRedisClient(): RedisClient {
  const { sentinels, sentinelName, clusterNodes, url } = serverConfig.redis;

  if (sentinels && sentinels.length > 0) {
    return createSentinel({
      name: sentinelName ?? "mymaster",
      sentinelRootNodes: sentinels.map((sentinel) => {
        const [host, port] = sentinel.split(":");
        return { host, port: Number(port ?? 26379) };
      }),
    }) as unknown as RedisClient;
  }

  if (clusterNodes && clusterNodes.length > 0) {
    return createCluster({
      rootNodes: clusterNodes.map((node) => {
        const [host, port] = node.split(":");
        return { url: `redis://${host}:${port ?? 6379}` };
      }),
    }) as unknown as RedisClient;
  }

  return createClient({ url });
}

/** Thrown when a Redis operation fails; callers receive this stable error instead of the raw client error. */
export class RedisUnavailableError extends Error {
  readonly operation: string;

  constructor(operation: string, options?: ErrorOptions) {
    super("Redis is unavailable", options);
    this.name = "RedisUnavailableError";
    this.operation = operation;
  }
}

export interface RedisMetrics {
  failuresTotal: number;
  failuresByOperation: Record<string, number>;
  lastFailureAt: string | null;
  /** Number of times callers had to fall back because Redis was unavailable. */
  unavailableTotal: number;
}

const redisMetrics: RedisMetrics = {
  failuresTotal: 0,
  failuresByOperation: {},
  lastFailureAt: null,
  unavailableTotal: 0,
};

function recordFailure(operation: string): void {
  redisMetrics.failuresTotal++;
  redisMetrics.failuresByOperation[operation] =
    (redisMetrics.failuresByOperation[operation] ?? 0) + 1;
  redisMetrics.lastFailureAt = new Date().toISOString();
}

/** Increments the `REDIS_UNAVAILABLE` metric counter for each fallback. */
export function recordRedisUnavailable(): void {
  redisMetrics.unavailableTotal++;
}

export type CircuitState = "closed" | "open" | "half-open";

export interface CircuitBreakerOptions {
  /** Consecutive failures required to open the circuit. */
  failureThreshold: number;
  /** Time in ms the circuit stays open before allowing a half-open probe. */
  resetTimeoutMs: number;
}

const DEFAULT_CIRCUIT_OPTIONS: CircuitBreakerOptions = {
  failureThreshold: 5,
  resetTimeoutMs: 30_000,
};

export interface CircuitBreakerSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: string | null;
  lastFailureAt: string | null;
}

class CircuitBreaker {
  private state: CircuitState = "closed";
  private consecutiveFailures = 0;
  private openedAt: number | null = null;
  private lastFailureAt: number | null = null;
  private readonly options: CircuitBreakerOptions;

  constructor(options: CircuitBreakerOptions = DEFAULT_CIRCUIT_OPTIONS) {
    this.options = options;
  }

  /** Returns the current state, transitioning open -> half-open once the timeout elapses. */
  getState(): CircuitState {
    if (
      this.state === "open" &&
      this.openedAt !== null &&
      Date.now() - this.openedAt >= this.options.resetTimeoutMs
    ) {
      this.state = "half-open";
    }
    return this.state;
  }

  isOpen(): boolean {
    return this.getState() === "open";
  }

  recordSuccess(): void {
    this.state = "closed";
    this.consecutiveFailures = 0;
    this.openedAt = null;
  }

  recordFailure(): void {
    this.consecutiveFailures++;
    this.lastFailureAt = Date.now();
    if (this.state === "half-open" || this.consecutiveFailures >= this.options.failureThreshold) {
      this.state = "open";
      this.openedAt = Date.now();
    }
  }

  snapshot(): CircuitBreakerSnapshot {
    return {
      state: this.getState(),
      consecutiveFailures: this.consecutiveFailures,
      openedAt: this.openedAt === null ? null : new Date(this.openedAt).toISOString(),
      lastFailureAt: this.lastFailureAt === null ? null : new Date(this.lastFailureAt).toISOString(),
    };
  }

  reset(): void {
    this.state = "closed";
    this.consecutiveFailures = 0;
    this.openedAt = null;
    this.lastFailureAt = null;
  }
}

const circuitBreaker = new CircuitBreaker();

/** Returns a snapshot of the Redis circuit breaker state. */
export function getRedisCircuitState(): CircuitBreakerSnapshot {
  return circuitBreaker.snapshot();
}

/** Resets the circuit breaker (primarily for tests). */
export function resetRedisCircuitBreaker(): void {
  circuitBreaker.reset();
}

function monitorCommands<T extends object>(redisClient: T): T {
  return new Proxy(redisClient, {
    get(target, property) {
      const member = Reflect.get(target, property, target) as unknown;
      if (typeof member !== "function") return member;

      return (...args: unknown[]) => {
        const result = member.apply(target, args) as unknown;
        if (
          result &&
          typeof result === "object" &&
          "then" in result &&
          typeof result.then === "function"
        ) {
          return Promise.resolve(result).catch((err: unknown) => {
            recordFailure("command");
            throw new RedisUnavailableError("command", { cause: err });
          });
        }
        return result;
      };
    },
  });
}

/** Returns a copy of the in-process Redis failure counters. */
export function getRedisMetrics(): RedisMetrics {
  return {
    ...redisMetrics,
    failuresByOperation: { ...redisMetrics.failuresByOperation },
  };
}

/**
 * Executes a Redis operation through the circuit breaker.
 *
 * When the circuit is open, `RedisUnavailableError` is thrown immediately
 * without touching the network. A successful call closes the circuit; a failed
 * call records the failure and may open it.
 */
export async function withCircuitBreaker<T>(
  operation: string,
  action: () => Promise<T>
): Promise<T> {
  if (circuitBreaker.isOpen()) {
    recordRedisUnavailable();
    throw new RedisUnavailableError(operation);
  }

  try {
    const result = await action();
    circuitBreaker.recordSuccess();
    return result;
  } catch (err) {
    circuitBreaker.recordFailure();
    recordFailure(operation);
    throw new RedisUnavailableError(operation, { cause: err });
  }
}

/**
 * Runs a Redis-backed operation with a graceful fallback.
 *
 * If Redis is unavailable (circuit open or the operation fails), the fallback
 * is executed instead and the `REDIS_UNAVAILABLE` metric counter is incremented.
 */
export async function withRedisFallback<T>(
  operation: string,
  action: (_redis: Awaited<ReturnType<typeof getRedisClient>>) => Promise<T>,
  fallback: () => T | Promise<T>
): Promise<T> {
  try {
    return await withCircuitBreaker(operation, () => withRedis(operation, action));
  } catch {
    recordRedisUnavailable();
    return fallback();
  }
}

/**
 * Returns a connected Redis client, creating and connecting one on first call.
 * Subsequent calls return the same singleton instance.
 *
 * @returns A connected `redis` client instance.
 * @throws Will throw if the initial connection to Redis fails.
 */
export async function getRedisClient(): Promise<ReturnType<typeof createClient>> {
  if (client?.isOpen) return client;
  if (connecting) return connecting;

  const newClient = createRedisClient();
  const monitoredClient = monitorCommands(newClient);
  let connectionErrorRecorded = false;
  newClient.on("error", (err: Error) => {
    connectionErrorRecorded = true;
    recordFailure("client");
    console.error("[Redis]", err.message);
  });
  client = monitoredClient;

  connecting = newClient
    .connect()
    .then(() => monitoredClient)
    .catch((err: unknown) => {
      if (client === monitoredClient) client = null;
      if (!connectionErrorRecorded) recordFailure("connection");
      throw new RedisUnavailableError("connection", { cause: err });
    })
    .finally(() => {
      connecting = null;
    });

  return connecting;
}

/** Executes a Redis operation and gives callers a stable outage error. */
export async function withRedis<T>(
  operation: string,
  action: (_redis: Awaited<ReturnType<typeof getRedisClient>>) => Promise<T>
): Promise<T> {
  return withCircuitBreaker(operation, async () => action(await getRedisClient()));
}

/**
 * Gracefully disconnects the Redis client singleton.
 * Should be called during application shutdown to avoid connection leaks.
 * Safe to call even if the client was never connected.
 *
 * @returns Resolves when the client has been disconnected.
 */
export async function closeRedisClient(): Promise<void> {
  if (client) {
    await client.quit();
    client = null;
    console.log("[redis] Client disconnected.");
  }
  circuitBreaker.reset();
}

/**
 * Creates and connects a **dedicated** subscriber client.
 *
 * Redis pub/sub requires a separate connection — the subscriber client cannot
 * issue regular commands while it is in subscribe mode.  Callers are
 * responsible for calling `subscriber.quit()` when done (e.g. when an SSE
 * connection closes).
 *
 * @returns A new, connected Redis subscriber client.
 */
export async function createSubscriberClient() {
  if (circuitBreaker.isOpen()) {
    recordRedisUnavailable();
    throw new RedisUnavailableError("subscriber");
  }
  const subscriber = createRedisClient();
  subscriber.on("error", (err: Error) => console.error("[Redis subscriber]", err));
  try {
    await subscriber.connect();
    circuitBreaker.recordSuccess();
    return subscriber;
  } catch (err) {
    circuitBreaker.recordFailure();
    recordFailure("subscriber");
    throw new RedisUnavailableError("subscriber", { cause: err });
  }
}

/**
 * Returns the Redis channel name for gift status change events.
 *
 * Convention: `gift:status:<giftId>`
 */
export function giftStatusChannel(giftId: string): string {
  return `gift:status:${giftId}`;
}

/**
 * Named export of the raw redis client getter for services that import `redis` directly.
 * @deprecated Use `getRedisClient()` instead.
 */
export const redis = {
  get: async (key: string) => withRedis("event_indexer_cursor", (client) => client.get(key)),
  set: async (key: string, value: string) =>
    withRedis("event_indexer_cursor", (redis) => redis.set(key, value)),
  setEx: async (key: string, ttl: number, value: string) =>
    withRedis("other", (redis) => redis.setEx(key, ttl, value)),
  del: async (key: string) => withRedis("other", (redis) => redis.del(key)),
  incr: async (key: string) => withRedis("other", (redis) => redis.incr(key)),
  expire: async (key: string, ttl: number) => withRedis("other", (redis) => redis.expire(key, ttl)),
  ttl: async (key: string) => withRedis("other", (redis) => redis.ttl(key)),
};

/**
 * In-memory fallback counter used by rate limiting when Redis is unavailable.
 * Scoped per instance; entries expire after their TTL.
 */
const memoryCounters = new Map<string, { count: number; expiresAt: number }>();

export function incrementMemoryCounter(key: string, ttlSeconds: number): number {
  const now = Date.now();
  const existing = memoryCounters.get(key);
  if (!existing || existing.expiresAt <= now) {
    memoryCounters.set(key, { count: 1, expiresAt: now + ttlSeconds * 1000 });
    return 1;
  }
  existing.count++;
  return existing.count;
}

export function getMemoryCounter(key: string): number {
  const existing = memoryCounters.get(key);
  if (!existing || existing.expiresAt <= Date.now()) return 0;
  return existing.count;
}

export function clearMemoryCounters(): void {
  memoryCounters.clear();
}

/**
 * Increments a rate-limit counter, falling back to an in-memory counter when
 * Redis is unavailable. Returns the current count and whether the fallback was used.
 */
export async function incrementRateLimitCounter(
  key: string,
  ttlSeconds: number
): Promise<{ count: number; fallback: boolean }> {
  try {
    const count = await withCircuitBreaker("rate_limit", () =>
      withRedis("rate_limit", async (client) => {
        const value = await client.incr(key);
        if (value === 1) await client.expire(key, ttlSeconds);
        return value;
      })
    );
    return { count, fallback: false };
  } catch {
    recordRedisUnavailable();
    return { count: incrementMemoryCounter(key, ttlSeconds), fallback: true };
  }
}

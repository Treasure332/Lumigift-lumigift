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
}

const redisMetrics: RedisMetrics = {
  failuresTotal: 0,
  failuresByOperation: {},
  lastFailureAt: null,
};

function recordFailure(operation: string): void {
  redisMetrics.failuresTotal++;
  redisMetrics.failuresByOperation[operation] =
    (redisMetrics.failuresByOperation[operation] ?? 0) + 1;
  redisMetrics.lastFailureAt = new Date().toISOString();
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
  try {
    return await action(await getRedisClient());
  } catch (err) {
    recordFailure(operation);
    throw new RedisUnavailableError(operation, { cause: err });
  }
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
  const subscriber = createRedisClient();
  subscriber.on("error", (err: Error) => console.error("[Redis subscriber]", err));
  await subscriber.connect();
  return subscriber;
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

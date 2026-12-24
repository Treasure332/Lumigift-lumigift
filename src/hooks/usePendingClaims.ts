"use client";

/**
 * usePendingClaims — count of funded gifts waiting to be claimed by the
 * signed-in user (Issue #634).
 *
 * - Fetched when the first consumer mounts (session init) and cached for
 *   5 minutes in a module-level cache shared by every consumer, so navigating
 *   around never re-requests it. Concurrent consumers share one request.
 * - Visitors who are not signed in get `0` (the API answers 401). That result
 *   is never cached, so signing in and calling {@link invalidatePendingClaims}
 *   loads the real count.
 * - Failures degrade silently to `0`: a badge must never break the navbar.
 * - No provider is required, so the Navbar renders anywhere (tests, stories).
 */

import { useEffect, useState } from "react";

export const PENDING_CLAIMS_CACHE_MS = 5 * 60 * 1000;

interface CacheEntry {
  count: number;
  fetchedAt: number;
}

let cache: CacheEntry | null = null;
let inFlight: Promise<number> | null = null;
const listeners = new Set<(count: number) => void>();

function publish(count: number): void {
  listeners.forEach((listener) => listener(count));
}

/** Fetches the count from the API. Returns -1 for "not signed in". */
async function request(): Promise<number> {
  try {
    const res = await fetch("/api/v1/gifts/pending-claims");
    if (res.status === 401) return -1;
    if (!res.ok) return 0;
    const json = (await res.json()) as
      | { success: true; data: { count: number } }
      | { success: false };
    if (!json.success || !Number.isFinite(json.data.count)) return 0;
    return Math.max(0, Math.floor(json.data.count));
  } catch {
    return 0;
  }
}

/**
 * Returns the cached count when it is younger than 5 minutes, otherwise
 * fetches a fresh one (sharing any request already in flight).
 */
export async function loadPendingClaims(now: number = Date.now()): Promise<number> {
  if (cache && now - cache.fetchedAt < PENDING_CLAIMS_CACHE_MS) return cache.count;
  if (!inFlight) {
    inFlight = request()
      .then((result) => {
        if (result < 0) {
          cache = null; // signed out: do not cache, so a later sign-in refetches
          return 0;
        }
        cache = { count: result, fetchedAt: Date.now() };
        return result;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

/** Drops the cache and refreshes every mounted consumer (e.g. after signing in). */
export async function invalidatePendingClaims(): Promise<void> {
  cache = null;
  publish(await loadPendingClaims());
}

/** Test helper: resets module state between tests. */
export function resetPendingClaimsCache(): void {
  cache = null;
  inFlight = null;
  listeners.clear();
}

export function usePendingClaims(): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let active = true;
    const listener = (next: number) => {
      if (active) setCount(next);
    };
    listeners.add(listener);
    void loadPendingClaims().then(listener);
    return () => {
      active = false;
      listeners.delete(listener);
    };
  }, []);

  return count;
}

/**
 * k6 load test — Concurrent scheduler runs against the unlock cron route
 *
 * Issue #683: Add load test scenario for concurrent gift unlock scheduler
 *
 * Fires 10 scheduler-like calls at the same time against
 * `GET /api/v1/cron/unlock` and checks that the gifts seeded as `locked`
 * are unlocked exactly once in total. Each response reports how many gifts
 * that run processed, so the sum across all 10 calls must equal the number
 * of eligible gifts. A sum above that means double-processing; below means
 * gifts were skipped.
 *
 * Prerequisites (staging only):
 *   - Database seeded with EXPECTED_UNLOCKS gifts that are locked and whose
 *     unlock time has passed (1,000 in CI).
 *   - CRON_SECRET matches the staging deployment.
 *
 * Usage:
 *   BASE_URL=https://staging.lumigift.com CRON_SECRET=<secret> \
 *   EXPECTED_UNLOCKS=1000 \
 *     k6 run load-tests/cron-unlock-concurrent.k6.js \
 *     --out json=load-tests/results/cron-unlock-concurrent-$(date +%s).json
 */

import http from "k6/http";
import { check } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

// ─── Config ────────────────────────────────────────────────────────────────────
const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";
const CRON_SECRET = __ENV.CRON_SECRET;
const EXPECTED_UNLOCKS = parseInt(__ENV.EXPECTED_UNLOCKS || "1000", 10);
const CONCURRENT_RUNS = 10;

// ─── Custom metrics ────────────────────────────────────────────────────────────
const unlocksProcessed = new Counter("cron_unlocks_processed_total");
const runErrors = new Rate("cron_unlock_run_errors");
const runDuration = new Trend("cron_unlock_run_duration_ms", true);

// ─── Options ───────────────────────────────────────────────────────────────────
export const options = {
  scenarios: {
    concurrent_scheduler_runs: {
      executor: "per-vu-iterations",
      vus: CONCURRENT_RUNS,
      iterations: 1,
      maxDuration: "2m",
    },
  },
  thresholds: {
    // Exactly-once: total unlocks across all concurrent runs must equal the seeded count.
    // > EXPECTED means a gift was processed twice; < EXPECTED means gifts were skipped.
    cron_unlocks_processed_total: [`count==${EXPECTED_UNLOCKS}`],
    cron_unlock_run_errors: ["rate==0"],
    http_req_failed: ["rate==0"],
    cron_unlock_run_duration_ms: ["p(95)<30000"],
  },
};

// ─── Main scenario ─────────────────────────────────────────────────────────────
export function setup() {
  if (!CRON_SECRET) {
    throw new Error("CRON_SECRET must be set");
  }
}

export default function () {
  const res = http.get(`${BASE_URL}/api/v1/cron/unlock`, {
    headers: { Authorization: `Bearer ${CRON_SECRET}` },
    timeout: "60s",
  });

  runDuration.add(res.timings.duration);

  const ok = check(res, {
    "status is 200": (r) => r.status === 200,
    "response reports processed count": (r) => {
      try {
        return typeof r.json("data.processed") === "number";
      } catch {
        return false;
      }
    },
  });

  runErrors.add(!ok);

  if (ok) {
    unlocksProcessed.add(res.json("data.processed"));
  }
}

export function handleSummary(data) {
  const total = data.metrics.cron_unlocks_processed_total?.values?.count ?? 0;
  const p95 = Math.round(data.metrics.cron_unlock_run_duration_ms?.values?.["p(95)"] ?? 0);
  const errorRate = ((data.metrics.cron_unlock_run_errors?.values?.rate ?? 0) * 100).toFixed(2);
  const verdict = total === EXPECTED_UNLOCKS ? "PASS (exactly once)" : "FAIL";

  const summary = [
    "# Concurrent Cron Unlock Summary",
    "",
    `- Concurrent runs    : ${CONCURRENT_RUNS}`,
    `- Expected unlocks   : ${EXPECTED_UNLOCKS}`,
    `- Total processed    : ${total}`,
    `- Exactly-once check : ${verdict}`,
    `- Run p95 duration   : ${p95} ms`,
    `- Run error rate    : ${errorRate}%`,
  ].join("\n");

  console.log(summary);

  return { stdout: summary };
}

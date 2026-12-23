# Chaos Test Results

> **Suite:** `chaos-tests/` (run via `chaos-tests/run-chaos-suite.ts`)
> **Infrastructure:** `chaos-tests/docker-compose.chaos.yml` (Postgres 16, Redis 7, Toxiproxy 2.9.0)
> **Results file:** `chaos-results.json` (written by the orchestrator on each run)

---

## Status

No chaos run has been recorded against this document yet. The figures below are targets and the
expected behaviour, not measured results. Update the **Run log** section with real output before
citing any number here.

---

## PostgreSQL Failover Contract

| Requirement | Target | Where it is enforced |
| --- | --- | --- |
| Reconnect to replica / new primary after failover | ≤ 10 s from restore | `chaos-postgres.test.ts` ("Connection pool reconnects…") |
| In-flight request that cannot complete | `503` + `Retry-After` header | `src/server/errors.ts` (`mapError`), `src/server/middleware/index.ts` (`withErrorHandler`) |
| No data corruption in `gift` table after failover | 0 partial or duplicated rows | **Not yet covered** (see Gaps) |
| No sensitive data in 5xx/503 bodies | No stack traces, DSNs, driver codes | `expectNoSensitiveData` in `chaos-postgres.test.ts` |

### 503 behaviour

Database connectivity failures are mapped to:

- HTTP status `503`
- Body `code: "SERVICE_UNAVAILABLE"`, generic `error` message (no driver internals)
- Header `Retry-After: 5` (`DB_UNAVAILABLE_RETRY_AFTER_SECONDS`)

Recognised failures: Node network codes (`ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `EPIPE`,
`EAI_AGAIN`), SQLSTATE class `08` (connection exception), `57P01`–`57P03` (shutdown), `53300`
(too many connections), and node-postgres messages such as "Connection terminated unexpectedly"
and "timeout exceeded when trying to connect".

Any other unexpected error still maps to `500 INTERNAL_ERROR`.

---

## Scenario Coverage

| Scenario | Injection | Covered by | Status |
| --- | --- | --- | --- |
| Network partition | Toxiproxy `chaos-postgres` disabled | `chaos-postgres.test.ts` | Covered (partition is simulated at the proxy, not the network) |
| Slow query / timeout | Toxiproxy `timeout` toxic (3 s) | `chaos-postgres.test.ts` | Covered |
| High latency | Toxiproxy `latency` toxic (5 s ± 500 ms) | `chaos-postgres.test.ts` | Covered (asserts only that a response is returned) |
| Primary pod kill | Stop/kill the primary container | — | **Not covered** |
| Replica promotion / new primary | Promote standby, repoint pools | — | **Not covered** (`refreshCredentials()` swap is not exercised by chaos tests) |
| Data integrity in `gift` table | Row/count checks before and after failover | — | **Not covered** |

---

## Gaps (open)

1. **Primary pod kill** is not injected. Add a `docker kill` step to the orchestrator; the compose
   file has a single Postgres service and no standby.
2. **Failover target** is not configured. The app reads `primaryEndpoint` / `readReplicaEndpoint`
   from config, but the compose stack has no replica or promotion step.
3. **`Retry-After` is not asserted** in `chaos-postgres.test.ts`. The 503 assertions check status
   and body only.
4. **No `gift` table integrity check.** Nothing compares row counts or statuses before and after a
   failover.
5. **Results are not produced.** `chaos-results.json` is written, but this document is not updated
   from it automatically.

---

## Run log

| Date | Commit | Suite result | Notes |
| --- | --- | --- | --- |
| — | — | — | No run recorded yet |

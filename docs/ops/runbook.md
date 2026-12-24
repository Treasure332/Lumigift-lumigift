# Production Incident Runbook

This runbook provides procedures for handling common production incidents in Lumigift. Each incident includes symptoms, diagnosis steps, resolution steps, and escalation paths.

## General Guidelines

- **Alert Channels**: Incidents are alerted via PagerDuty (Sentry, uptime monitor and CloudWatch integrations — see [On-Call & Escalation](#on-call--escalation)), Vercel monitoring, or manual reports
- **Response Times**:
  - P0 (Critical): <15 minutes
  - P1 (High): <1 hour
  - P2 (Medium): <4 hours
- **Communication**: Update stakeholders via Slack #incidents channel
- **Post-Mortem**: Conduct blameless post-mortem for all P0/P1 incidents
- **Logs Dashboard**: Grafana Explore (Loki) at `${GRAFANA_URL}/explore` — see [Log Aggregation](#log-aggregation)
- **SLO Dashboard**: Grafana SLO overview (availability, p95 latency, payment success rate, error-budget burn rate) at `${GRAFANA_URL}/d/lumigift-slo` — see [SLO Dashboards](./slo-dashboards.md)

## Escalation Contacts

Scenario sections reference these roles. Fill in the named person and PagerDuty
escalation policy before the H-3 sign-off; a `<...>` placeholder means it is not yet set.

| Role               | Who to contact                          | When                                          | Channel                                  |
| ------------------ | --------------------------------------- | --------------------------------------------- | ---------------------------------------- |
| On-call engineer   | PagerDuty service `<lumigift-primary>`  | Any P0 or P1 alert, first responder           | PagerDuty page                           |
| Engineering lead   | `<name / handle>`                       | Data restoration, code fixes, P1 escalation   | PagerDuty escalate, then Slack `#incidents` |
| CTO                | `<name / handle>`                       | Widespread outage, revenue or payment impact, security incident | PagerDuty escalate, then Slack `#incidents` |
| Security team      | `<name / handle>`                       | Suspected compromise, PII leak, key exposure  | Slack `#security` + PagerDuty            |
| Paystack support   | Paystack dashboard support              | Paystack API or webhook outage                | Paystack dashboard                       |
| Vercel support     | Vercel dashboard support                | Cron system or platform outage                | Vercel dashboard                         |

## Database Connection Failure

### Symptoms

- API endpoints return 500 errors with "database connection failed"
- Application logs show `ConnectionError` or `ECONNREFUSED`
- Dashboard shows stale data
- User login/registration fails

### Diagnosis Steps

1. Check Vercel function logs for connection errors
2. Verify PostgreSQL instance status in cloud provider dashboard
3. Check connection pool exhaustion: `SELECT count(*) FROM pg_stat_activity WHERE state = 'idle in transaction';`
4. Test database connectivity: `psql -h $DB_HOST -U $DB_USER -d $DB_NAME -c "SELECT 1"`
5. Check for long-running queries: `SELECT pid, now() - query_start, query FROM pg_stat_activity WHERE state != 'idle' ORDER BY query_start;`

### Resolution Steps

1. **Connection Pool Exhaustion**:
   - Restart affected Vercel functions
   - Increase pool size if pattern persists (update `DATABASE_URL` with `?pool_size=20`)

2. **Database Instance Down**:
   - Restart database instance via cloud provider console
   - If restart fails, restore from latest backup — follow the restore drill
     procedure in [database-backup.md](./database-backup.md) (RTO < 1 hour)
   - Update DNS/connection strings if instance migrated

3. **Network Issues**:
   - Check VPC security groups allow connections from Vercel
   - Verify SSL certificates are valid
   - Test from different regions

### Escalation Path

- If database unrecoverable: Escalate to engineering lead for data restoration
  (see [database-backup.md](./database-backup.md) for the backup/restore drill)
- If widespread outage: Escalate to CTO for customer communication
- Page the on-call engineer via PagerDuty per [Escalation Contacts](#escalation-contacts)

## Redis Outage

### Symptoms

- Paystack webhook processing fails
- Cron jobs don't execute
- Application logs show Redis connection errors
- User payments stuck in "processing" state

### Diagnosis Steps

1. Check Redis instance status in cloud provider
2. Test connectivity: `redis-cli -h $REDIS_HOST -p $REDIS_PORT ping`
3. Check Redis memory usage: `redis-cli info memory`
4. Verify AOF persistence status: `redis-cli info persistence`
5. Check for long-running Lua scripts: `redis-cli script kill` (if applicable)

### Resolution Steps

1. **Redis Instance Down**:
   - Restart Redis instance
   - If AOF corrupted, follow recovery procedure in `docs/ops/redis.md`
   - Re-queue missed jobs from PostgreSQL backup

2. **Memory Exhaustion**:
   - Increase Redis instance size
   - Clear expired keys: `redis-cli keys "*" | xargs redis-cli del` (careful!)
   - Implement key expiration policies

3. **Connection Issues**:
   - Check Redis ACLs allow application connections
   - Verify TLS configuration if enabled

### Escalation Path

- If data loss: Escalate to engineering lead for job reconstruction
- If Redis cluster issues: Contact cloud provider support

## Stellar Network Degradation

### Symptoms

- Gift claims fail with "network error"
- Contract deployments timeout
- Application logs show Stellar RPC errors
- Users report "transaction failed" messages

### Diagnosis Steps

1. Check Stellar network status: https://status.stellar.org/
2. Test RPC connectivity: `curl -X POST https://soroban-rpc.stellar.org -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}'`
3. Check Horizon API: `curl https://horizon.stellar.org/`
4. Monitor Soroban RPC latency and error rates
5. Check application logs for `NetworkError` or `TimeoutError`

### Resolution Steps

1. **Temporary Network Issues**:
   - Implement exponential backoff retry logic
   - Switch to backup RPC endpoints if available
   - Queue failed transactions for later retry

2. **RPC Node Issues**:
   - Update RPC URLs to healthy nodes
   - Implement RPC failover in application config

3. **Horizon API Issues**:
   - Use alternative Horizon instances
   - Implement caching for frequently accessed data

### Escalation Path

- If network-wide outage: Monitor Stellar status page, no immediate action
- If application-specific: Escalate to engineering team for code fixes

### Stellar Horizon Outage

Horizon serves account and transaction lookups used by refunds, escrow
verification and the reconciliation job. Use this when Horizon specifically is
down, not Soroban RPC.

#### Symptoms

- Gift status checks and refund verification time out or return `5xx`
- Logs show `NetworkError` or `TimeoutError` against `horizon.stellar.org`
- `/api/health?deep=1` reports the Stellar check as failing

#### Diagnosis Steps

1. Confirm the outage is upstream: `curl -sS -m 10 -o /dev/null -w "%{http_code}\n" https://horizon.stellar.org/`
   (`200` = Horizon reachable; anything else = outage or network fault)
2. Check https://status.stellar.org/ for an incident
3. Confirm the app is using the configured Horizon URL (`STELLAR_HORIZON_URL`), not a stale value
4. Check whether writes are also failing (Soroban RPC) — if so, treat as [Stellar Network Degradation](#stellar-network-degradation)

#### Resolution Steps

1. If Horizon is down upstream: no code change. Pause manual refunds and status-dependent
   actions, and let the cron jobs retry. Do not hand-edit gift status from Horizon guesses.
2. If a healthy alternative Horizon endpoint exists, point `STELLAR_HORIZON_URL` at it in the
   Vercel environment and redeploy. Revert once the primary recovers.
3. After recovery, re-run the reconciliation job manually (see [Cron Job Failures](#cron-job-failures), Payment Reconciliation)
   and review any `cron.dead_letter` entries.

#### Escalation

- Upstream outage: monitor the status page; notify `#incidents` with the status link.
- Our config or code at fault: engineering lead (see [Escalation Contacts](#escalation-contacts)).

## Paystack Webhook Failures

### Symptoms

- Payments don't update gift status
- Users report successful payment but gift still "pending"
- Paystack dashboard shows webhook delivery failures
- Application logs show webhook signature validation errors

### Diagnosis Steps

1. Check Vercel function logs for webhook endpoint errors
2. Verify webhook URL in Paystack dashboard matches production URL
3. Test webhook signature validation manually
4. Check Redis queue for stuck webhook jobs
5. Verify Paystack API key validity

### Resolution Steps

1. **Webhook URL Mismatch**:
   - Update webhook URL in Paystack dashboard
   - Resend failed webhooks via Paystack dashboard

2. **Signature Validation Issues**:
   - Verify `PAYSTACK_SECRET_KEY` environment variable
   - Check webhook payload parsing logic

3. **Processing Failures**:
   - Clear Redis queue and reprocess webhooks
   - Manually update affected gift statuses from Paystack dashboard data

### Escalation Path

- If Paystack API issues: Contact Paystack support
- If widespread payment failures: Escalate to CTO for payment provider communication

## Cron Job Failures

Lumigift runs four scheduled jobs. Each has its own section below covering
**how to verify the job ran**, **common failure reasons**, and a **manual retry
procedure**. All cron routes are `GET` endpoints protected by `CRON_SECRET`
(sent as `Authorization: Bearer $CRON_SECRET`).

### Shared Cron Concepts

**Schedules** (configured in `vercel.json`):

| Job                  | Route                          | Schedule            | Max expected duration |
| -------------------- | ------------------------------ | ------------------- | --------------------- |
| Unlock scheduler     | `/api/v1/cron/unlock`          | every minute        | < 30 s                |
| Gift expire          | `/api/v1/cron/expire`          | daily at 02:00 UTC  | < 5 min               |
| Payment reconcile    | `/api/v1/cron/reconcile`       | every 6 hours       | < 10 min              |
| Occasion reminders   | `/api/v1/cron/occasion-reminders` | daily at 08:00 UTC | < 5 min             |
| Event indexer        | `/api/v1/cron/index-events`    | every 5 minutes     | < 2 min               |

**Structured logs** — every run emits a `cron.run` log line with fields
`job`, `status` (`ok`/`error`), `durationMs`, and `processed`. Failures emit
`cron.dead_letter` with `metric=cron.dead_letter`. Query in Grafana Explore:

```logql
{service="lumigift"} | json | metric = "cron.run"
{service="lumigift"} | json | metric = "cron.dead_letter"
```

**Dead-letter store** — failed payloads are retained in Redis for 7 days:

```bash
redis-cli keys "cron:dead-letter:*"
redis-cli get "cron:dead-letter:cron/v1/unlock"
```

**Healthcheck pings** — each job pings its healthcheck endpoint on success
(`CRON_HEALTHCHECK_URL_<JOB>`). A missing ping for longer than the job's
schedule interval is the primary alert signal.

**Response codes** — `200` = job completed; `401` = `CRON_SECRET` wrong or
missing; `500` = job threw (check `cron.run` / `cron.dead_letter` logs and
Sentry, fix the cause, then re-trigger).

---

### Unlock Scheduler (`/api/v1/cron/unlock`)

Unlocks gifts whose `unlock_time` has passed and submits the on-chain unlock.

#### Verify the job ran

1. Logs: `{service="lumigift"} | json | metric = "cron.run" | job = "unlock"`
   — expect one entry per minute with `status="ok"`.
2. Healthcheck: confirm a ping within the last 2 minutes at the unlock
   healthcheck endpoint.
3. DB state — no gift should remain locked past its unlock time:
   ```sql
   SELECT count(*) FROM gifts
   WHERE status = 'locked' AND unlock_time < NOW() - INTERVAL '5 minutes';
   ```
   A non-zero count after 5 minutes indicates the scheduler is not running.
4. Vercel cron dashboard shows successful invocations for the last hour.

#### Common failure reasons

- `CRON_SECRET` rotated but not updated in Vercel env → `401` on every run.
- Database connection pool exhausted → `500`, `ConnectionError` in logs.
- Stellar RPC latency/timeouts → unlock transactions queued but not submitted.
- Long-running run overlapping the next minute (lock contention).
- Dead-letter entries present: `redis-cli keys "cron:dead-letter:*unlock*"`.

#### Manual retry

```bash
curl -X GET "https://lumigift.app/api/v1/cron/unlock" \
  -H "Authorization: Bearer $CRON_SECRET"
```

Then re-run the DB check above; it should return `0`. If specific gifts remain
locked, inspect the dead-letter payload for that run and escalate.

---

### Gift Expire (`/api/v1/cron/expire`)

Expires unclaimed gifts past their expiry window and triggers refunds.

#### Verify the job ran

1. Logs: `{service="lumigift"} | json | metric = "cron.run" | job = "expire"`
   — expect one entry per day shortly after 02:00 UTC.
2. Healthcheck: confirm a ping within the last 26 hours.
3. DB state — no gift should remain unexpired past its window:
   ```sql
   SELECT count(*) FROM gifts
   WHERE status = 'locked' AND expires_at < NOW() - INTERVAL '1 hour';
   ```
4. Vercel cron dashboard shows a successful invocation for today.

#### Common failure reasons

- Job exceeded the function timeout on a large backlog → partial run, `500`.
- Refund transaction failures (Stellar network issues) → gifts marked
  `expire_failed`; check `cron.dead_letter` payloads.
- Schedule misconfigured (timezone drift) → job runs at the wrong hour.
- Database connectivity issues from the cron function.

#### Manual retry

```bash
curl -X GET "https://lumigift.app/api/v1/cron/expire" \
  -H "Authorization: Bearer $CRON_SECRET"
```

The job is idempotent — re-running processes only gifts not yet expired. If the
backlog is large, re-trigger in batches and monitor `durationMs` in `cron.run`.

---

### Payment Reconciliation (`/api/v1/cron/reconcile`)

Reconciles Paystack payment records against gift status and flags mismatches.

#### Verify the job ran

1. Logs: `{service="lumigift"} | json | metric = "cron.run" | job = "reconcile"`
   — expect one entry every 6 hours.
2. Healthcheck: confirm a ping within the last 8 hours.
3. DB state — no payment should remain unreconciled beyond one cycle:
   ```sql
   SELECT count(*) FROM payments
   WHERE status = 'pending' AND created_at < NOW() - INTERVAL '12 hours';
   ```
4. Vercel cron dashboard shows successful invocations for the last 24 hours.

#### Common failure reasons

- Paystack API outage or rate limiting → `500`, retry after the window.
- `PAYSTACK_SECRET_KEY` invalid/rotated → auth errors in logs.
- Mismatched records flagged for manual review (expected; check the report).
- Database connectivity issues from the cron function.

#### Manual retry

```bash
curl -X GET "https://lumigift.app/api/v1/cron/reconcile" \
  -H "Authorization: Bearer $CRON_SECRET"
```

Reconciliation is idempotent. After a successful run, review any records still
flagged as mismatched and resolve them via the admin interface.

---

### Occasion Reminders (`/api/v1/cron/occasion-reminders`)

Sends reminder notifications for upcoming gift occasions.

#### Verify the job ran

1. Logs: `{service="lumigift"} | json | metric = "cron.run" | job = "occasion-reminders"`
   — expect one entry per day shortly after 08:00 UTC.
2. Healthcheck: confirm a ping within the last 26 hours.
3. DB state — no reminder should remain unsent past its send window:
   ```sql
   SELECT count(*) FROM occasion_reminders
   WHERE status = 'pending' AND send_at < NOW() - INTERVAL '2 hours';
   ```
4. Vercel cron dashboard shows a successful invocation for today.

#### Common failure reasons

- Notification provider (email/SMS) outage → `500`, reminders left pending.
- Duplicate-send guard triggered by a partial previous run (expected).
- Schedule misconfigured (timezone drift).
- Database connectivity issues from the cron function.

#### Manual retry

```bash
curl -X GET "https://lumigift.app/api/v1/cron/occasion-reminders" \
  -H "Authorization: Bearer $CRON_SECRET"
```

The job is idempotent — already-sent reminders are skipped. Re-trigger after the
notification provider recovers and verify the DB check returns `0`.

---

### Cron Resolution & Escalation

1. **Cron Function Errors**: fix code, redeploy, re-trigger the missed job.
2. **Schedule Issues**: update cron expressions in `vercel.json` / Vercel dashboard.
3. **Timeout Issues**: optimize the job or split it into batches.
4. **Dead-Letter Recovery**: review the payload, fix the cause, re-trigger.

Escalation:

- If manual intervention needed: Escalate to engineering lead.
- If cron system down: Contact Vercel support.
- P0 (`unlock` missed > 5 min, `index-events` missed > 15 min): On-call engineer immediately.
- P1 (`reconcile` missed > 12 h, `expire` missed > 48 h, `occasion-reminders` missed > 48 h): Engineering lead.

### On-Call Sign-Off (H-3 Gate)

This runbook must be reviewed and signed off by the on-call team before the H-3
gate. Record each review below; add a new row for every review cycle.

| Date       | Reviewer (on-call) | Scope reviewed                                   | Sign-off |
| ---------- | ------------------ | ------------------------------------------------ | -------- |
| _pending_  | —                  | Cron sections (unlock, expire, reconcile, reminders) | —    |

> **Gate rule:** No production release may proceed past H-3 until the current
> on-call rotation has signed off on this runbook.

### PagerDuty Link

This runbook is the canonical reference linked from the Lumigift PagerDuty
service. The PagerDuty service notes and each alert's "Runbook" link point to:

```
https://github.com/<org>/lumigift/blob/main/docs/ops/runbook.md
```

When this file moves, update the PagerDuty service Runbook URL and the alert
action links so on-call engineers land on the correct section.

## Payment Reconciliation Mismatches

### Symptoms

- Sentry alert `PaymentReconciliationMismatch` fires (tag `service: payment-reconciliation`)
- `level = "error"` logs with `metric = "payment.reconciliation.mismatch"` in the log aggregator
- A user reports a payment that succeeded at Paystack/Stripe but the gift is still `pending`/`funded` (or vice versa)
- Rows accumulate in the `reconciliation_errors` table

### How alerting works

The reconciliation job (`payment-reconciliation.service.ts`, run by the
`/api/v1/cron/reconcile` cron every 6 hours) compares Paystack/Stripe records against the
database. On every mismatch it:

1. Writes a row to `reconciliation_errors` (provider, provider reference, gift id, expected vs
   actual status, raw provider payload, `resolved = false`).
2. Emits a structured `error`-level log entry with the fields
   `metric=payment.reconciliation.mismatch`, `provider`, `providerReference`, `giftId`,
   `expectedStatus`, `actualStatus`, `reconciliationErrorId`.
3. Sends an event to Sentry (tag `service: payment-reconciliation`,
   `alert: payment-reconciliation-mismatch`).

### Alert routing (PagerDuty / Sentry)

- **Sentry → PagerDuty**: the Sentry alert rule `PaymentReconciliationMismatch` is routed to the
  PagerDuty service **Lumigift Payments** via the Sentry PagerDuty integration.
  - Severity **P1** when ≥ 1 mismatch is detected (payments are money-critical).
  - Auto-resolve in PagerDuty when the Sentry issue is resolved (i.e. after the underlying
    mismatches are fixed and no new ones are detected in the next reconcile run).
- **Log-based alert**: Betterstack rule `level = "error"` AND
  `metric = "payment.reconciliation.mismatch"` > 0 in 5 min → Slack `#incidents`.
- If PagerDuty is unavailable, Sentry email alerts to the on-call rotation are the fallback.

### Diagnosis

1. List unresolved mismatches via the admin endpoint:
   ```bash
   curl -X GET "https://lumigift.app/api/v1/admin/reconciliation-errors?resolved=false&limit=50" \
     -H "Authorization: Bearer $ADMIN_API_TOKEN"
   ```
2. Inspect the rows directly if needed:
   ```sql
   SELECT id, provider, provider_reference, gift_id, expected_status, actual_status,
          created_at
   FROM reconciliation_errors
   WHERE resolved = false
   ORDER BY created_at ASC;
   ```
3. Cross-check the provider dashboard (Paystack/Stripe) for the referenced transaction.
4. Check the `cron.run` logs for the `reconcile` job and the Sentry issue for stack context.

### Resolution

1. Determine the source of truth: the payment provider record wins for payment status.
2. Correct the DB record (or re-trigger the reconcile cron if the fix is in code):
   ```sql
   UPDATE gifts SET status = '<correct_status>' WHERE id = '<gift_id>';
   ```
3. Re-run reconciliation to confirm no new mismatch is emitted:
   ```bash
   curl -X GET "https://lumigift.app/api/v1/cron/reconcile" \
     -H "Authorization: Bearer $CRON_SECRET"
   ```
4. After investigation, mark the row(s) resolved:
   ```sql
   UPDATE reconciliation_errors
   SET resolved = true, resolved_at = NOW(), resolved_by = '<your-name>',
       resolution_notes = '<what was done>'
   WHERE id = '<reconciliation_error_id>';
   ```
   (Or use the admin endpoint's resolve action if available.)
5. Resolve the Sentry issue once the backlog of unresolved rows is empty.

### Escalation Path

- Any mismatch involving real money movement: on-call engineer immediately (P1).
- > 10 unresolved mismatches or a systematic pattern: escalate to engineering lead and CTO.
- Suspected double-charge / double-refund: **STOP** manual corrections and escalate to CTO.

## Application Performance Degradation
=======

### Symptoms

- API response times >5 seconds
- High error rates (>5%)
- Database CPU/memory usage spikes
- User reports of slow loading

### Diagnosis Steps

1. Check Vercel function metrics and logs
2. Monitor database performance: slow query logs
3. Check Redis memory and connection counts
4. Review recent deployments for performance regressions
5. Test external API dependencies (Paystack, Stellar)

### Resolution Steps

1. **Database Performance**:
   - Add missing indexes on frequently queried columns
   - Optimize slow queries
   - Scale database instance if needed

2. **Application Issues**:
   - Roll back recent deployments if suspected
   - Implement caching for expensive operations
   - Scale Vercel function concurrency

3. **External Dependencies**:
   - Implement circuit breakers for failing services
   - Add timeouts and retry logic

### Escalation Path

- If performance doesn't improve: Escalate to engineering team for deep analysis
- If affecting revenue: Escalate to CTO

## High Error Rate

Fires as `LumigiftHighErrorRate` (`level = "error"` count > 10 in 5 minutes, see
[Log Aggregation](#log-aggregation)) or when the canary gate in
`deploy-canary.yml` breaches 1% 5xx over 15 minutes.

### Symptoms

- `LumigiftHighErrorRate` alert in PagerDuty / Slack `#incidents`
- 5xx rate above 1% sustained over 5 minutes (SLO dashboard)
- Sentry issue spike on a single route or error type

### Diagnosis Steps

1. Open the Grafana Explore Loki query and group errors by route and message:
   `{service="lumigift"} | json | level = "error"`
2. Check whether it started at a deploy: compare the alert start time with the latest
   Vercel production deployment time.
3. Identify the dependency: `ConnectionError` → [Database Connection Failure](#database-connection-failure);
   `ECONNREFUSED` to Redis → [Redis Outage](#redis-outage); Paystack or Horizon errors →
   their sections.
4. Check Sentry for the top issue and its first-seen release.

### Resolution Steps

1. **Caused by a recent deploy**: roll back using [Manual Rollback Procedure](#blue-green--canary-deployment-and-rollback).
   This is the fastest mitigation; do it before debugging.
2. **Caused by a dependency**: follow that dependency's section. Do not redeploy the app to "fix" an upstream outage.
3. **Caused by a bad config or secret**: check the variable named in the error, then see
   [Secret Rotation](#secret-rotation) if a key was recently changed.
4. Confirm recovery: error rate below 1% for 5 minutes in Grafana, and the alert auto-resolves.

### Escalation

- Not resolved in 30 minutes for P0 (payments or unlocks failing): CTO.
- Any change to a dependency that affects money movement: CTO before any manual status correction.

## Secret Rotation

Covers rotating application secrets. Stellar server signing key and database
credentials have dedicated, step-by-step procedures in
[key-rotation.md](./key-rotation.md); do not improvise those.

### Secrets and Where They Are Used

| Secret                        | Used by                                | Rotation owner        |
| ----------------------------- | -------------------------------------- | --------------------- |
| `CRON_SECRET`                 | All `/api/v1/cron/*` routes            | Engineering lead      |
| `PAYSTACK_SECRET_KEY`         | Payments, webhook signature checks     | Engineering lead      |
| `STELLAR_SERVER_SECRET_KEY`   | Escrow transaction signing             | See key-rotation.md   |
| DB credentials                | App connection pool                    | Automated, see key-rotation.md |

### Routine Rotation (non-emergency)

1. Generate the new value in the secrets manager (AWS Secrets Manager or Vault), not in a terminal history.
2. For `CRON_SECRET` and `PAYSTACK_SECRET_KEY`, update the value in Vercel production
   environment variables and redeploy. Update the same secret in the Paystack dashboard
   or any external scheduler that calls the cron routes **before** the old value is removed.
3. Verify: `curl -X GET "https://lumigift.app/api/v1/cron/reconcile" -H "Authorization: Bearer $CRON_SECRET"`
   returns `200`; a `401` means a mismatch, so check the variable name and value.
4. Revoke the old value and record the rotation in [key-rotation-log.md](./key-rotation-log.md).

### Emergency Rotation (suspected compromise)

1. Notify the security team immediately (see [Escalation Contacts](#escalation-contacts)).
2. Rotate the affected secret now, using the same steps as above. Skip the overlap window.
3. For `STELLAR_SERVER_SECRET_KEY`, follow the **Emergency Rotation** section in
   [key-rotation.md](./key-rotation.md) (remove the old signer immediately).
4. Review access logs for the period the secret may have been exposed, and rotate any
   secret that was stored or logged alongside it.
5. File an incident report.

### Escalation

- Routine rotation issues: engineering lead.
- Any suspected compromise: security team and CTO immediately.

## Failed Migration Rollback

Migrations follow the expand → migrate → contract strategy in
[blue-green-migrations.md](./blue-green-migrations.md). The rollback depends on
which phase failed.

### Symptoms

- Deploy job for the migration fails, or the app returns 500s on queries touching
  the changed table or column
- Errors such as `column ... does not exist` or `relation ... does not exist`
- Migration tool reports a partially applied migration

### Diagnosis Steps

1. Identify the migration and phase from the migration file name and its PR.
2. Check whether the migration is partially applied in the production database:
   `SELECT * FROM <migration-table> ORDER BY 1 DESC LIMIT 5;` (use the table your migration runner records)
3. Check the app version: is the old app still serving traffic (canary / blue side)?
4. Check the migration's rollback comment or `down` script (see blue-green-migrations.md).

### Resolution Steps

1. **Phase 1 (expand) failed or partially applied**:
   - Run the rollback statement from the migration's rollback comment, for example
     `ALTER TABLE gifts DROP COLUMN IF EXISTS new_col;`, only after confirming no
     application version reads the new column.
   - Roll the app back to the previous deployment if the new version depends on it.
2. **Phase 2 (migrate/back-fill) failed**: stop the back-fill job, leave the expanded
   schema in place (it is backward-compatible), and fix the back-fill query. Do not roll
   back the schema.
3. **Phase 3 (contract) caused errors**: a dropped column or table cannot be rolled back
   with SQL. Restore the affected table from the latest backup per
   [database-backup.md](./database-backup.md) (RTO < 1 hour). Phase 3 should only run after
   Phase 2 has been stable for 24 hours, so check that first.
4. **Locks or long-running migration**: cancel the statement
   (`SELECT pg_cancel_backend(<pid>);`) only after confirming it is the migration and not a
   user-facing query. Then re-run as a batched migration.

### Escalation

- Phase 3 data loss or restore needed: engineering lead, then CTO if gifts or payments are affected.
- Any change to live money data: stop and escalate to CTO before running more SQL.

## Security Incident

### Symptoms

- Unusual login attempts or API usage
- Unexpected data modifications
- Security monitoring alerts
- User reports of unauthorized access

### Diagnosis Steps

1. Review application security logs
2. Check for suspicious IP addresses or user agents
3. Verify API key usage and permissions
4. Audit recent database changes
5. Check for malware or unauthorized code deployments

### Resolution Steps

1. **Immediate Response**:
   - Rotate compromised credentials
   - Block suspicious IPs
   - Disable affected user accounts

2. **Investigation**:
   - Preserve logs and evidence
   - Conduct security audit
   - Implement additional monitoring

3. **Recovery**:
   - Restore from clean backups if needed
   - Update security policies

### Escalation Path

- Always escalate to CTO and security team
- Involve legal if data breach suspected
- Notify affected users if necessary

## Communication Templates

### Internal Incident Update

```
🚨 Incident Update: [Brief Title]

Status: [Investigating|Identified|Resolved]
Impact: [Description of user impact]
Timeline:
- Detected: [Time]
- Current status: [What we know]
- ETA: [If known]

Next update: [Time]
```

### Customer Communication

```
Subject: Lumigift Service Update

Dear valued user,

We're experiencing [brief issue description] that may affect [specific functionality].

Our team is working to resolve this quickly. Service should be restored by [ETA].

We apologize for any inconvenience.

Best,
Lumigift Team
```

---

_This runbook is reviewed quarterly and updated as systems evolve. Last reviewed: [Date]_

## Log Aggregation

**Dashboard**: Grafana Explore (Loki) at `${GRAFANA_URL}/explore`. Logs are queryable by
`requestId`, `userId`, `giftId` and `level`; the `LumigiftHighErrorRate` alert fires when
the error rate exceeds 1% over 5 minutes. Setup, queries and retention:
[log-aggregation.md](./log-aggregation.md).

### Overview

All application logs are emitted as structured JSON (pino) to stdout. In production
the log stream is shipped to **Logtail / Betterstack** via the `LOG_AGGREGATION_URL`
and `LOG_AGGREGATION_TOKEN` environment variables.

### Setup

1. Create a **HTTP source** in Betterstack (or your chosen provider).
2. Copy the ingest URL and token into your deployment environment:
   ```
   LOG_AGGREGATION_URL=https://in.logs.betterstack.com
   LOG_AGGREGATION_TOKEN=<source-token>
   ```
3. Set `LOG_LEVEL=info` in production (use `debug` locally).

### Retention Policy

Configure **30-day retention** in the Betterstack source settings
(Sources → your source → Retention).

### Alerts

Configure the following alert rules in Betterstack (or equivalent):

| Alert            | Condition                                               | Channel          |
| ---------------- | ------------------------------------------------------- | ---------------- |
| High error rate  | `level = "error"` count > 10 in 5 min                   | Slack #incidents |
| Auth failures    | `service = "auth"` + `level = "error"` > 5 in 1 min     | Slack #incidents |
| Payment failures | `service = "paystack"` + `level = "error"` > 3 in 5 min | Slack #incidents |

### Key Metrics Dashboard

Create a dashboard with these queries:

- **Request rate**: count of `level = "info"` logs per minute
- **Error rate**: count of `level = "error"` logs per minute
- **Auth errors**: filter `service = "auth"` + `level = "error"`
- **P95 latency**: if using pino-http, filter on `responseTime` field

### Sensitive Data

The logger redacts the following fields before shipping:
`phone`, `recipientPhone`, `recipientPhoneHash`, `authorization`, `cookie`.

---

## Escrow Contract Recovery

> **Scope**: Lumigift uses a Soroban escrow contract on Stellar to time-lock USDC gifts.
> This section covers recovery procedures for stuck or failed contract operations.

### State Machine Reference

The on-chain escrow state machine has three states:

| State            | Meaning                                                    |
| ---------------- | ---------------------------------------------------------- |
| `NotInitialized` | Contract deployed but `initialize` not yet called          |
| `Initialized`    | USDC locked; waiting for `unlock_time`                     |
| `Claimed`        | Recipient called `claim`; USDC transferred                 |
| `Cancelled`      | Sender called `cancel` before `unlock_time`; USDC returned |

Query current state:

```bash
stellar contract invoke \
  --id $STELLAR_ESCROW_CONTRACT_ID \
  --network $STELLAR_NETWORK \
  -- get_state
```

---

### Incident: Failed `initialize` (Gift Never Locked)

#### Symptoms

- Gift record in PostgreSQL has `status = 'pending'` or `status = 'funded'`
- On-chain `get_state` returns `NotInitialized`
- No Stellar transaction hash recorded for the escrow funding

#### Diagnosis

1. Check the gift record in the DB:
   ```sql
   SELECT id, status, stellar_tx_hash, created_at FROM gifts WHERE id = '<gift_id>';
   ```
2. Verify on-chain state:
   ```bash
   stellar contract invoke --id $STELLAR_ESCROW_CONTRACT_ID --network testnet -- get_state
   ```
3. Check Stellar Horizon for the deploy transaction:
   ```bash
   curl "https://horizon.stellar.org/transactions/$STELLAR_TX_HASH"
   ```
4. Check application logs for `EscrowError` or `initialize` failure messages.

#### Resolution

**Option A — Re-initialize (preferred if contract is NotInitialized)**:

1. Confirm USDC has been transferred to the contract address (check Horizon).
2. Call `initialize` again via the deployment script:
   ```bash
   STELLAR_NETWORK=testnet ts-node scripts/deploy-contract.ts
   ```
3. Update the DB record with the new transaction hash:
   ```sql
   UPDATE gifts SET stellar_tx_hash = '<new_hash>', status = 'locked' WHERE id = '<gift_id>';
   ```

**Option B — Refund sender (if contract can't be initialized)**:

1. If USDC is stuck in the contract with no way to call `initialize`, escalate to engineering.
2. A contract upgrade or admin recovery path may be required.
3. Manually refund the sender from the operations wallet as a last resort.

#### Prevention

- Ensure `initialize` is called atomically with the USDC transfer in the gift creation flow.
- Monitor for gifts with `status = 'funded'` older than 10 minutes.

---

### Incident: Stuck `claim` (Recipient Cannot Claim)

#### Symptoms

- Unlock time has passed but recipient reports "claim failed"
- On-chain state is `Initialized` (not `Claimed`)
- Application logs show `HostError`, `InvokeError`, or timeout from `claim` call

#### Diagnosis

1. Confirm unlock time has passed:
   ```bash
   stellar contract invoke --id $STELLAR_ESCROW_CONTRACT_ID --network mainnet -- get_state
   # Also check unlock_time field
   ```
2. Check Stellar network status: https://status.stellar.org/
3. Review application logs for the failed claim transaction hash.
4. Check if the transaction was submitted but failed on-chain:
   ```bash
   curl "https://horizon.stellar.org/transactions/$FAILED_TX_HASH"
   ```
5. Check ledger entry TTL — if the contract entry has expired, `claim` will fail:
   ```bash
   stellar contract read --id $STELLAR_ESCROW_CONTRACT_ID --network mainnet
   ```

#### Resolution

**Case 1 — Transient network error (most common)**:

1. Retry the claim via the API or admin interface.
2. Claims are idempotent if the contract is still `Initialized`.
3. If the retry succeeds, update DB:
   ```sql
   UPDATE gifts SET status = 'claimed', claimed_at = NOW() WHERE id = '<gift_id>';
   ```

**Case 2 — Contract TTL expired (ledger entry archived)**:

1. Extend the contract TTL using the Stellar CLI:
   ```bash
   stellar contract extend \
     --id $STELLAR_ESCROW_CONTRACT_ID \
     --ledgers-to-extend 518400 \
     --source $STELLAR_SERVER_SECRET_KEY \
     --network mainnet
   ```
2. Retry the claim after TTL extension.

**Case 3 — Recipient key issue**:

1. Verify the recipient Stellar address is funded (minimum 1 XLM reserve).
2. If not, fund the recipient account before retrying:
   ```bash
   stellar account fund --account $RECIPIENT_ADDRESS --network testnet
   ```

#### Prevention

- Monitor contract TTL and auto-extend via cron before expiry.
- Alert on gifts with `unlock_time < NOW()` and `status != 'claimed'` after 30 minutes.

---

### Incident: Failed `cancel` (Sender Cannot Reclaim)

#### Symptoms

- Sender requests cancellation before unlock time
- `cancel` transaction fails or times out
- On-chain state remains `Initialized`

#### Diagnosis

1. Confirm unlock time has NOT yet passed (cancel is only valid before unlock):
   ```bash
   stellar contract invoke --id $STELLAR_ESCROW_CONTRACT_ID --network mainnet -- get_state
   ```
2. Verify the caller is the original sender (contract enforces sender-only cancel).
3. Check for Stellar network congestion or fee issues.

#### Resolution

1. Retry the cancel with an increased fee:
   ```bash
   stellar contract invoke \
     --id $STELLAR_ESCROW_CONTRACT_ID \
     --source $STELLAR_SERVER_SECRET_KEY \
     --network mainnet \
     --fee 10000 \
     -- cancel
   ```
2. If cancel succeeds, update the DB:
   ```sql
   UPDATE gifts SET status = 'cancelled', cancelled_at = NOW() WHERE id = '<gift_id>';
   ```
3. Verify USDC returned to sender via Horizon:
   ```bash
   curl "https://horizon.stellar.org/accounts/$SENDER_ADDRESS"
   ```

#### No-Duplicate-Transfer Rule

> **Critical**: Never manually transfer USDC to the sender if a `cancel` transaction is pending or has been submitted. Always verify the on-chain state before any manual action to avoid double-refund.

---

### Incident: DB ↔ On-Chain Reconciliation Mismatch

#### Symptoms

- PostgreSQL `gifts.status` does not match on-chain contract state
- Event indexer has fallen behind or missed events
- User sees wrong status in dashboard

#### Diagnosis

1. Query DB status for affected gifts:
   ```sql
   SELECT id, status, stellar_tx_hash, unlock_time, claimed_at FROM gifts
   WHERE stellar_tx_hash IS NOT NULL AND status NOT IN ('claimed', 'cancelled')
   ORDER BY unlock_time DESC LIMIT 20;
   ```
2. For each gift, check on-chain state:
   ```bash
   stellar contract invoke --id $STELLAR_ESCROW_CONTRACT_ID --network mainnet -- get_state
   ```
3. Cross-reference with Stellar event logs:
   ```bash
   stellar events \
     --id $STELLAR_ESCROW_CONTRACT_ID \
     --network mainnet \
     --start-ledger <start>
   ```

#### Resolution

1. **Reconcile manually** for each mismatched gift:
   - On-chain `Claimed` but DB `locked` → update DB to `claimed`
   - On-chain `Cancelled` but DB `locked` → update DB to `cancelled`
   - On-chain `Initialized` but DB `claimed` → investigate double-entry (escalate)

2. **Restart the event indexer** to catch up:

   ```bash
   # Trigger re-indexing via the cron endpoint
   curl -X POST https://lumigift.app/api/cron/index-events \
     -H "Authorization: Bearer $CRON_SECRET"
   ```

3. **Verify reconciliation**:
   ```sql
   -- Should return 0 rows after successful reconciliation
   SELECT id, status FROM gifts
   WHERE stellar_tx_hash IS NOT NULL
     AND status = 'locked'
     AND unlock_time < NOW() - INTERVAL '1 hour';
   ```

#### Prevention

- Run reconciliation check daily via cron.
- Alert if any gift has `unlock_time < NOW() - 30min` and `status = 'locked'`.

---

### Escalation Path for Escrow Incidents

| Scenario                               | Action                                                         |
| -------------------------------------- | -------------------------------------------------------------- |
| Contract TTL expired                   | Engineering lead — extend TTL immediately                      |
| USDC stuck (no valid state transition) | CTO + Engineering — contract upgrade required                  |
| Double-transfer risk detected          | **STOP ALL OPERATIONS** — escalate to CTO                      |
| Reconciliation mismatch > 10 gifts     | Engineering on-call — investigate event indexer                |
| Stellar network outage                 | Monitor https://status.stellar.org/ — no action until restored |

---

## Blue-Green / Canary Deployment and Rollback

Lumigift releases use a canary-first, blue-green promotion strategy. No change
goes to 100% of production traffic without passing a canary window and an
explicit human approval. The workflow lives in `.github/workflows/deploy-canary.yml`.

### Release Flow

1. **Deploy canary (10% of traffic)**
   - Merging to `main` triggers `deploy-canary.yml`, which deploys the new build
     as a Vercel preview/canary deployment and routes **10% of production traffic**
     to it.
   - The previous (stable) deployment continues to serve the remaining 90%
     (the "blue" side of blue-green).

2. **Baseline capture (before any traffic shift)**
   - The workflow reads the production error rate over the 10 minutes before
     routing and stores it as the **baseline**. If Sentry cannot be read, no
     traffic is routed.

3. **Monitoring window (10 minutes)**
   - The canary is monitored for **10 minutes**, polled every 2 minutes.
   - The gate metric is the **error rate** (errored requests / total requests),
     read from the Sentry Stats API by `scripts/canary-error-rate.sh`.

4. **Automatic rollback on error-rate breach**
   - If the error rate **exceeds baseline + 1 percentage point** at any poll,
     the workflow **automatically rolls back**: traffic is shifted back to the
     stable deployment (canary traffic set to 0%) and the canary is discarded.
     A Slack alert is sent when `SLACK_WEBHOOK_URL` is set. No approval is needed.
   - A Sentry read failure during monitoring counts as a breach (fail closed).
   - A failed smoke test on the canary also triggers the same rollback.
   - Detection happens within one poll (≤2 min) of the breach; the rollback job
     then runs. Target: traffic restored within 5 minutes of the breach.

5. **Promote to production (explicit approval)**
   - If the canary stays at or below baseline + 1% for the full window, the workflow
     pauses at the `production` GitHub Environment, which requires **explicit
     approval** from a designated reviewer.
   - On approval, the canary is promoted to 100% of traffic (green becomes blue).

### Approving Promotion in GitHub Actions

1. Open the running `deploy-canary.yml` run in the **Actions** tab.
2. The job `promote-to-production` will show **"Waiting for approval"**.
3. Click **Review deployments**, select the `production` environment, and click
   **Approve and deploy**.
4. Only members of the required reviewers configured on the `production`
   environment (Settings → Environments → `production`) can approve.

> **Do not approve** if the canary error rate is trending toward baseline + 1%, if there are
> open P0/P1 incidents, or outside the agreed release window.

### Triggering an Automatic Rollback

The automatic rollback is built into `deploy-canary.yml` (job
`auto-rollback-canary`) and fires without intervention when the error-rate gate
or the canary smoke tests fail. To stop a canary yourself (e.g. you spot a
regression the metric missed), either cancel the run before promotion, or
shift canary traffic back to 0% directly:

```bash
# Set the canary traffic split to 0% (stable serves 100%).
# Uses the same secrets as deploy-canary.yml: VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_EDGE_CONFIG_ID.
npm install -g vercel@latest
vercel edge-config update "$VERCEL_EDGE_CONFIG_ID" \
  --token "$VERCEL_TOKEN" \
  --scope "$VERCEL_ORG_ID" \
  --patch '[{"op":"upsert","key":"canaryTrafficPercent","value":0}]'
```

Verify the change took effect before closing the incident (see
[Post-Rollback Verification](#post-rollback-verification)). If the canary run is
still active, cancel it so promotion cannot resume.

### Manual Rollback Procedure

Use this when a bad release has already reached 100% of traffic, or when the
automated path is unavailable.

**Option A — Vercel dashboard (preferred)**

1. Open the project in the Vercel dashboard → **Deployments**.
2. Locate the last known-good **Production** deployment (the previous blue).
3. Use the deployment's **⋯ → Promote to Production** action to instantly shift
   100% of traffic back to it.

**Option B — Vercel CLI**

```bash
# List recent deployments to find the last known-good one
vercel ls --token $VERCEL_TOKEN

# Roll production back to the previous deployment
vercel rollback --token $VERCEL_TOKEN

# Or roll back to a specific deployment URL
vercel rollback <deployment-url> --token $VERCEL_TOKEN
```

### Post-Rollback Verification

After rolling back, confirm the system is healthy before closing the incident:

1. **Error rate recovered**: Grafana/Loki error rate back below 1% over 5 minutes
   (`LumigiftHighErrorRate` alert resolved).
2. **Traffic on stable build**: Vercel dashboard shows the previous deployment
   serving 100% of production traffic.
3. **Smoke checks pass**:
   ```bash
   curl -fsS https://lumigift.app/api/health
   curl -fsS https://lumigift.app/api/v1/gifts
   ```
4. **Cron jobs healthy**: no new `cron.dead_letter` entries (see
   [Cron Job Failure](#cron-job-failure)).
5. **Data integrity**: confirm no partial writes from the bad release (check
   recent DB changes and, for escrow, run the reconciliation query in
   [DB ↔ On-Chain Reconciliation Mismatch](#incident-db--on-chain-reconciliation-mismatch)).
6. **Communicate**: post a resolution update in Slack `#incidents` and open a
   blameless post-mortem for any P0/P1.

---

## Staging vs Production Drift (Issue #673)

The **Staging Environment Parity Check** (`.github/workflows/staging-parity.yml`)
compares staging and production in three ways:

| Check | Job | What is compared | Names/metadata only? |
|---|---|---|---|
| Staging keys | `env-parity` | Keys from `.env.example` the workflow can map, present in the `staging` environment | Yes (presence flags) |
| Production keys | `env-parity-production` | Same mapped keys, present in the `production` environment, diffed against staging | Yes |
| Schema | `schema-parity` | `public` schema column/type catalog; applied migration versions if both DBs have a `schema_migrations` table | Yes (no row data) |

### Where results show up

- **PR to `main`:** a comment titled "Staging ↔ Production …" is created or
  updated on the PR, listing each missing or extra key and column by name.
- **Job summary:** every run writes the same report to the Actions run summary.
- **Slack:** sent when `SLACK_WEBHOOK_URL` is configured.

### What blocks a merge

- Drift on a **push to `main`**, or on a **same-repo PR to `main`**, fails the
  `Parity Gate` job.
- Drift on `develop`, on the weekly schedule, or via the `staging.yml` call is
  reported but does not fail anything. This is deliberate, so a staging deploy
  is never blocked by drift.
- Fork PRs and Dependabot PRs cannot read environment secrets. Their results are
  reported but never fail the gate.
- **Required setup:** the gate only blocks a merge if `Parity Gate` is a required
  status check on `main` (Settings → Branches → branch protection → Require status
  checks). Without that, a failing gate is only a red X.

### Resolving common drift scenarios

Check the PR comment or job summary first. It names the exact keys and columns.

**1. Key missing from staging (`env-parity` fails)**
- Add it to the `staging` environment: `gh secret set <NAME> --env staging`
  (or `gh variable set <NAME> --env staging` for non-secret values such as
  `STAGING_APP_URL`).
- Re-run the workflow. Do not copy production secret values into staging.

**2. Key missing from production (`env-parity-production` fails with "defined in staging but MISSING from production")**
- Generate a new value for production and set it: `gh secret set <NAME> --env production`.
  Follow [Production Secret Management](./production-secret-management.md).
- Never copy the staging secret value into production. Staging and production
  secrets should differ.

**3. Key defined in production but not in staging**
- Usually a production-only setting that was added by hand. Either add it to
  staging, or, if it is intentionally production-only, record that decision in
  `.env.example` and in the mapping.

**4. Key shows as a warning, not a failure ("no staging presence mapping")**
- The check cannot see GitHub secret/var names it has not been told about. Add
  the key to the `presence_for` case and to the `HAS_*` env block in **both**
  `env-parity` and `env-parity-production`, keeping the `MAPPED_KEYS` list in sync.

**5. Schema structure differs (column defined in one database only)**
- Find the migration that adds or removes the column in `migrations/`. The repo
  applies these by hand (see [ADR 0004](../adr/0004-database-postgresql.md)).
- If the migration is missing from one database, apply it there. Staging first,
  then production, using the same `psql "$DATABASE_URL" -f migrations/<file>.sql`
  form as `docs/local-dev-setup.md`. Run `bash scripts/lint-migrations.sh` first.
- If production has a column no migration file creates (a manual hotfix), do not
  drop it. Add a migration file that reproduces the current state, then record it.

**6. "Migration-version check not run" (informational)**
- The repo has no migration tracking table, so only the schema structure is
  compared. To turn on version comparison, create the tracking table once in each
  database, then record each migration as it is applied:

  ```sql
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version    text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  );
  INSERT INTO schema_migrations (version) VALUES ('0011_account_deletion_grace_period')
    ON CONFLICT DO NOTHING;
  ```

  Backfill the rows for migrations already applied to each database before the
  first run. Otherwise the check will report every old migration as drift.

**7. "Could not read" or "Skipped" in the schema report**
- `STAGING_DATABASE_URL` or `PRODUCTION_DATABASE_URL` is missing from the
  `staging` environment, or `psql` failed. Open the job log: it shows the `psql`
  exit codes. The GitHub runner must be able to reach both databases.

**8. Production environment waits for approval on every PR to `main`**
- The `env-parity-production` job uses the `production` environment. If that
  environment has required reviewers, each run waits for approval, and the gate
  cannot finish. Either remove required reviewers from that environment, or
  accept that PRs to `main` need an approval. Do not remove the check.

---

## Chaos Engineering Tests (Issue #297)

Lumigift runs a weekly chaos engineering suite that verifies the app degrades
gracefully when Redis or Postgres becomes unavailable mid-request.

### Infrastructure

Chaos tests use [Toxiproxy](https://github.com/Shopify/toxiproxy) to proxy
connections to Redis and Postgres. Toxiproxy lets the test runner inject
failures (hard kill, timeout, latency) without restarting the real services.

| Component           | Direct port | Toxiproxy port | Proxy name       |
| ------------------- | ----------- | -------------- | ---------------- |
| Postgres            | 5433        | 5434           | `chaos-postgres` |
| Redis               | 6380        | 6381           | `chaos-redis`    |
| Toxiproxy admin API | —           | 8474           | —                |

### Running locally

```bash
# Start infrastructure
docker compose -f chaos-tests/docker-compose.chaos.yml up -d

# Run the full suite
npm run chaos:test
# Results written to chaos-results.json

# Run individual suites
CHAOS_MODE=1 npx jest chaos-tests/chaos-redis.test.ts --runInBand --forceExit
CHAOS_MODE=1 npx jest chaos-tests/chaos-postgres.test.ts --runInBand --forceExit

# Tear down
docker compose -f chaos-tests/docker-compose.chaos.yml down
```

### CI schedule

The chaos suite runs as a GitHub Actions optional step on a weekly schedule
(Tuesdays, 06:00 UTC) via `.github/workflows/chaos-tests.yml`. It can also be
triggered manually via the GitHub Actions UI (`workflow_dispatch`).

Results are uploaded as CI artifacts and summarized in the GitHub step summary.

### Redis failure policy (reference)

The full Redis failure policy is documented in
`docs/ops/redis-failure-policy.md`. Key rules tested by the chaos suite:

| Operation                       | Expected behavior on Redis failure               |
| ------------------------------- | ------------------------------------------------ |
| OTP send (`/api/auth/send-otp`) | HTTP 503 — fail closed, no OTP delivered         |
| OTP verification                | HTTP 503 — fail closed, no code accepted         |
| Health check (`/api/health`)    | Returns response with `checks.redis: "degraded"` |

### Postgres failure policy

| Operation                           | Expected behavior on Postgres failure                                 |
| ----------------------------------- | --------------------------------------------------------------------- |
| Any API read (e.g. `/api/v1/gifts`) | HTTP 503 or structured 500 — no stack trace in response               |
| Health check                        | Returns response with `checks.database: "degraded"` (not a 500 crash) |
| Recovery                            | Requests succeed within one connection-pool cycle after restore       |

### Chaos test results log

| Date                | Redis suite | Postgres suite | Notes                                  |
| ------------------- | ----------- | -------------- | -------------------------------------- |
| _First run pending_ | —           | —              | CI weekly job will populate this table |

> **Policy:** If a chaos test fails in CI, create an incident issue and
> investigate within the P2 response window (4 hours). Update this table with
> the outcome once resolved.

_Section added 2026-10-20 — Issue #297_

# Log Retention Policy

> **Issue #102 / #709** — Add centralized structured log retention policy and structured
> log shipping to the observability platform.  
> Acceptance criteria: PII and credentials are redacted; retention meets policy;
> log shipping verified end-to-end.

---

## Overview

All application logs are emitted as **structured JSON** via [pino](https://github.com/pinojs/pino)
to `stdout`. In production the log stream is shipped to **Logtail / Betterstack** (or a
compatible provider) via the `LOG_AGGREGATION_URL` and `LOG_AGGREGATION_TOKEN`
environment variables.

This document defines what is logged, how long it is retained, what is redacted, and
who may access logs.

---

## Log Levels

| Level   | Use                                                         | Production default |
| ------- | ----------------------------------------------------------- | ------------------ |
| `fatal` | Application cannot continue; immediate action required      | ✅ emitted         |
| `error` | Recoverable error requiring investigation                   | ✅ emitted         |
| `warn`  | Unexpected but non-fatal condition                          | ✅ emitted         |
| `info`  | Normal operational events (request in/out, cron runs, etc.) | ✅ emitted         |
| `debug` | Detailed diagnostic information                             | ❌ suppressed      |
| `trace` | Very low-level diagnostic information                       | ❌ suppressed      |

Set `LOG_LEVEL=debug` only in development or during an active incident investigation.
Never enable `trace` in production.

---

## Standard Log Fields

Every log line includes these base fields:

| Field           | Type   | Description                                       |
| --------------- | ------ | ------------------------------------------------- |
| `level`         | string | Log level (`info`, `error`, etc.)                 |
| `time`          | string | ISO 8601 timestamp (UTC)                          |
| `env`           | string | `NODE_ENV` value                                  |
| `app`           | string | Always `lumigift`                                 |
| `service`       | string | Emitting service/module (e.g. `auth`, `paystack`) |
| `correlationId` | string | UUID identifying the request chain                |
| `msg`           | string | Human-readable log message                        |

Additional context fields are included per log call (e.g. `giftId`, `userId`,
`durationMs`, `statusCode`).

---

## Redacted Fields

The following fields are **automatically redacted** by the pino logger before any log
line is written to stdout or shipped to the aggregation service. They are replaced with
the literal string `[REDACTED]`.

### PII (Personal Identifiable Information)

| Field path(s)        | Reason                            |
| -------------------- | --------------------------------- |
| `phone`              | User phone number                 |
| `recipientPhone`     | Recipient phone number            |
| `recipientPhoneHash` | Hashed phone (still PII-adjacent) |
| `email`              | User email address                |
| `recipientEmail`     | Recipient email address           |
| `*.phone`            | Nested phone fields               |
| `*.recipientPhone`   | Nested recipient phone fields     |
| `*.email`            | Nested email fields               |
| `*.recipientEmail`   | Nested recipient email fields     |
| `req.headers.cookie` | Session cookie                    |
| `req.headers.authorization` | Bearer / JWT token         |
| `*.jwt`              | JWT token fields                  |
| `*.accessToken`      | Access tokens                     |
| `*.refreshToken`     | Refresh tokens                    |
| `*.idToken`          | ID tokens                         |
======= REPLACE

<<<<<<< SEARCH
| Log type           | Retention    | Provider setting                                           |
| ------------------ | ------------ | ---------------------------------------------------------- |
| Application logs   | **30 days**  | CloudWatch log group (Terraform-managed)                   |
| Audit logs         | **1 year**   | CloudWatch log group (Terraform-managed) — compliance      |
| Access logs        | **90 days**  | CloudWatch log group (Terraform-managed)                   |
| Security/auth logs | **90 days**  | Separate Betterstack source, filter `service = "auth"`     |
| Error logs         | **30 days**  | Included in application logs; export P0 incidents to S3    |
=======
| Log type           | Retention    | Provider setting                                           |
| ------------------ | ------------ | ---------------------------------------------------------- |
| Application logs   | **30 days**  | CloudWatch log group (Terraform-managed)                   |
| Audit logs         | **2 years**  | CloudWatch log group (Terraform-managed) — compliance      |
| Access logs        | **90 days**  | CloudWatch log group (Terraform-managed)                   |
| Security/auth logs | **2 years**  | Separate Betterstack/Datadog source, filter `service = "auth"` |
| Error logs         | **30 days**  | Included in application logs; export P0 incidents to S3    |

### Credentials & Secrets

| Field path(s)               | Reason                        |
| --------------------------- | ----------------------------- |
| `req.headers.authorization` | Bearer tokens                 |
| `*.token`                   | Any nested `token` field      |
| `*.secret`                  | Any nested `secret` field     |
| `*.apiKey`                  | Any nested `apiKey` field     |
| `*.privateKey`              | Any nested `privateKey` field |
| `*.password`                | Any nested `password` field   |
| `*.paystackSignature`       | Webhook HMAC signature        |

> **Logging checklist for developers**: Before adding a new log call, verify it does
> not include raw phone numbers, payment card data, auth tokens, Stellar private keys,
> OTP codes, or any NDPR/GDPR-regulated data. If a new sensitive field pattern is
> identified, update the `redact.paths` array in `src/lib/logger.ts` and this document.

---

## Retention Policy

> **Issue #553** — Launch readiness gate M-5: production log retention policy.

| Log type           | Retention    | Provider setting                                           |
| ------------------ | ------------ | ---------------------------------------------------------- |
| Application logs   | **30 days**  | CloudWatch log group (Terraform-managed)                   |
| Audit logs         | **1 year**   | CloudWatch log group (Terraform-managed) — compliance      |
| Access logs        | **90 days**  | CloudWatch log group (Terraform-managed)                   |
| Security/auth logs | **90 days**  | Separate Betterstack source, filter `service = "auth"`     |
| Error logs         | **30 days**  | Included in application logs; export P0 incidents to S3    |

Logs **must not** be retained beyond these periods except for active incident investigations
(freeze the relevant window in your aggregation service) or legal holds (contact legal@lumigift.app).

### CloudWatch Retention (Terraform)

In production, CloudWatch log groups are provisioned and managed **exclusively via
Terraform** (`infra/terraform/`). Each log group sets an explicit `retention_in_days`
value:

| Log group                    | `retention_in_days` | Rationale                          |
| ---------------------------- | ------------------- | ---------------------------------- |
| `/lumigift/prod/app`         | `30`                | Application logs                   |
| `/lumigift/prod/audit`       | `730`               | Compliance requirement (2 years)   |
| `/lumigift/prod/access`      | `90`                | Access logs                        |

Retention **must not** be changed manually in the AWS console — any console change will
be reverted by the next `terraform apply` and will cause drift. To change retention,
open a PR against the Terraform configuration and follow the normal review process.

### Audit Log Table Pruning

The `audit_logs` PostgreSQL table (see [Audit Logs](#audit-logs-database) below) must be
retained for the same **2-year** period as the CloudWatch audit log group. The scheduled
pruning job must therefore delete rows older than **730 days** (not 90 days), keeping the
database and CloudWatch retention windows aligned:

```sql
-- Run monthly (or add to a migration):
DELETE FROM audit_logs WHERE created_at < NOW() - INTERVAL '730 days';
```

---

## Log Sources

### Application Logs (pino → stdout → Logtail / Datadog / Loki)

Shipped via the Logtail pino transport or HTTP ingestion:

```
LOG_AGGREGATION_URL=https://in.logs.betterstack.com
LOG_AGGREGATION_TOKEN=<source-token>
LOG_LEVEL=info
```

In production (Vercel), stdout is automatically captured. Configure the Betterstack
**Vercel integration** or set the above env vars to enable HTTP shipping.

#### Vercel Log Drain → Datadog / Loki / CloudWatch

For launch readiness (gate M-5) the primary pipeline is a **Vercel log drain** that
forwards the structured JSON stdout stream to the observability platform. Pick **one**
destination per environment and configure it in the Vercel dashboard
(Project → Settings → Log Drains) or via Terraform:

| Destination | Drain endpoint / format | Notes |
| ----------- | ----------------------- | ----- |
| **Datadog** | `https://http-intake.logs.datadoghq.com/api/v2/logs` (JSON, `dd-api-key` header) | Recommended; supports 30-day app / 2-year audit indexes |
| **Loki** (Grafana Cloud) | `https://logs-prod-<region>.grafana.net/loki/api/v1/push` (JSON, basic auth) | Set `X-Scope-OrgID`; retention via Grafana Cloud plan |
| **CloudWatch** | Vercel CloudWatch drain (IAM role) → `/lumigift/prod/app` | Retention enforced by Terraform `retention_in_days` |

Required environment variables for the drain (set in Vercel → Settings → Environment
Variables, production scope only):

```
LOG_DRAIN_PROVIDER=datadog        # datadog | loki | cloudwatch
LOG_DRAIN_ENDPOINT=<provider-url>
LOG_DRAIN_TOKEN=<api-key-or-basic-auth>
LOG_LEVEL=info
```

Routing rules:

- All logs (`level >= info`) → application index/log group (**30 days**).
- Logs with `service = "auth"` or `audit = true` → security/audit index/log group
  (**2 years**). Configure this as a provider-side filter/route on the drain so the
  retention window is applied at ingestion.

#### Verifying Log Shipping (≤ 60 seconds)

After configuring or changing the drain, verify end-to-end delivery:

1. Emit a uniquely tagged test log line from production (or a preview deployment wired
   to the same drain):

   ```bash
   curl -s https://<prod-host>/api/v1/health -H "x-log-test: verify-$(date +%s)"
   ```

   or, from a one-off script using the shared logger:

   ```ts
   logger.info({ verifyId: `verify-${Date.now()}` }, 'log shipping verification');
   ```

2. Note the `verifyId` / timestamp.
3. Query the destination (Datadog Logs Explorer, Grafana Loki `{app="lumigift"}`, or
   CloudWatch Logs Insights for `/lumigift/prod/app`) for the `verifyId`.
4. **Pass criteria:** the entry appears in the destination within **60 seconds** of
   emission, with `phone`, `email`, and JWT fields shown as `[REDACTED]`.
5. Record the verification date and result in the launch-readiness checklist. If the
   entry does not appear within 60 seconds, check the drain status in Vercel, the
   provider API key/token, and the provider ingestion lag before escalating.

### Audit Logs (database)

High-value operations (payment, claim, cancel, role change) are written to the
`audit_logs` PostgreSQL table by `src/server/services/audit.service.ts`. These are
queried via `GET /api/v1/admin/audit-logs` (admin-only).

Retention: the `audit_logs` table is pruned by a scheduled job after **730 days (2 years)**,
matching the CloudWatch audit log group retention required for compliance (see
[Audit Log Table Pruning](#audit-log-table-pruning) above):

```sql
-- Run monthly (or add to a migration):
DELETE FROM audit_logs WHERE created_at < NOW() - INTERVAL '730 days';
```

### Vercel Function Logs

Available in the Vercel dashboard (Project → Logs) with a 1-day rolling window in the
free tier and up to 30 days on Pro. Export to Betterstack for longer retention.

---

## Access Control

| Role             | Access                                                  |
| ---------------- | ------------------------------------------------------- |
| On-call engineer | Full read access to all log sources                     |
| Developer        | Read access to application logs; no audit log write     |
| Admin            | Full access including audit log queries                 |
| External auditor | Temporary read-only export; granted by engineering lead |

Access to the Betterstack dashboard is managed via SSO (Google Workspace).
Service accounts use API tokens stored in 1Password (Ops vault).

Do **not** share raw log exports containing unredacted data externally. If PII slips
through redaction, treat it as a data incident and notify the data protection officer.

---

## Alert Rules

Configure the following in Betterstack (or equivalent):

| Alert            | Condition                                                        | Channel                     |
| ---------------- | ---------------------------------------------------------------- | --------------------------- |
| High error rate  | `level = "error"` count > 10 in 5 min                            | Slack #incidents            |
| Auth failures    | `service = "auth"` + `level = "error"` > 5 in 1 min              | Slack #incidents            |
| Payment failures | `service = "paystack"` + `level = "error"` > 3 in 5 min          | Slack #incidents            |
| PII leak risk    | Any line containing `recipientPhone` or `phone` not `[REDACTED]` | Slack #security + PagerDuty |

---

## Related Documents

- [`docs/ops/runbook.md`](./runbook.md) — Incident response procedures
- [`docs/ops/cron-monitoring.md`](./cron-monitoring.md) — Cron job alerts
- [`docs/ops/slo-dashboards.md`](./slo-dashboards.md) — SLO thresholds and dashboards
- [`src/lib/logger.ts`](../../src/lib/logger.ts) — Logger implementation and redact config
- [`src/server/services/audit.service.ts`](../../src/server/services/audit.service.ts) — Audit log writes

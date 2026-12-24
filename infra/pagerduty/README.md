# PagerDuty on-call (Terraform template)

Creates the PagerDuty objects described in [`docs/ops/runbook.md`](../../docs/ops/runbook.md#on-call--escalation):

- two weekly schedules (primary and secondary, offset by one week) built from **at least 2 engineers**,
- an escalation policy: primary → (10 min) secondary → (10 min) engineering lead,
- the **Lumigift Production** service with a 5-minute acknowledgement timeout,
- an Events API v2 integration for Sentry and the uptime monitor.

```bash
export PAGERDUTY_TOKEN=...   # API token, never committed
cd infra/pagerduty
terraform init
terraform apply \
  -var='primary_oncall_user_ids=["PXXXXX1","PXXXXX2"]' \
  -var='engineering_lead_user_id=PXXXXX3' \
  -var='rotation_start=2026-01-05T10:00:00+01:00'
```

This is a standalone module (separate from `infra/terraform`) so it is not part of the application deploy.
After applying, follow **Verify the setup (test alert)** in the runbook and record the sign-off.

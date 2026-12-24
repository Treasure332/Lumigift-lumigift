# PagerDuty on-call configuration for Lumigift (issue #665).
#
# Standalone root module — it is NOT part of infra/terraform. Apply it separately:
#   export PAGERDUTY_TOKEN=...            # never commit this
#   cd infra/pagerduty && terraform init && terraform apply
#
# Documented in docs/ops/runbook.md ("On-Call & Escalation").

terraform {
  required_version = ">= 1.5"
  required_providers {
    pagerduty = {
      source  = "PagerDuty/pagerduty"
      version = "~> 3.0"
    }
  }
}

provider "pagerduty" {
  # Token is read from the PAGERDUTY_TOKEN environment variable.
}

variable "primary_oncall_user_ids" {
  description = "PagerDuty user IDs in the weekly rotation (at least 2 so there is always a primary and a secondary)."
  type        = list(string)

  validation {
    condition     = length(var.primary_oncall_user_ids) >= 2
    error_message = "The on-call rotation must contain at least 2 engineers."
  }
}

variable "engineering_lead_user_id" {
  description = "Final escalation target (not counted towards the 2-engineer minimum)."
  type        = string
}

variable "rotation_start" {
  description = "RFC 3339 start of the rotation (a Monday 10:00 Africa/Lagos handover), e.g. 2026-01-05T10:00:00+01:00."
  type        = string
}

resource "pagerduty_schedule" "primary" {
  name      = "Lumigift Production — Primary on-call"
  time_zone = "Africa/Lagos"

  layer {
    name                         = "Weekly rotation"
    start                        = var.rotation_start
    rotation_virtual_start       = var.rotation_start
    rotation_turn_length_seconds = 604800 # 7 days
    users                        = var.primary_oncall_user_ids
  }
}

# The same people, shifted by one turn, so the outgoing primary is next week's secondary.
resource "pagerduty_schedule" "secondary" {
  name      = "Lumigift Production — Secondary on-call"
  time_zone = "Africa/Lagos"

  layer {
    name                         = "Weekly rotation (offset by one week)"
    start                        = var.rotation_start
    rotation_virtual_start       = timeadd(var.rotation_start, "168h")
    rotation_turn_length_seconds = 604800
    users                        = var.primary_oncall_user_ids
  }
}

resource "pagerduty_escalation_policy" "production" {
  name      = "Lumigift Production — Primary → Secondary → Engineering Lead"
  num_loops = 1

  # Primary is notified immediately; if nobody acknowledges within 10 minutes the
  # incident escalates to the secondary. (Primary is re-notified at 5 minutes by
  # their personal notification rules — the 5-minute acknowledgement target.)
  rule {
    escalation_delay_in_minutes = 10
    target {
      type = "schedule_reference"
      id   = pagerduty_schedule.primary.id
    }
  }

  rule {
    escalation_delay_in_minutes = 10
    target {
      type = "schedule_reference"
      id   = pagerduty_schedule.secondary.id
    }
  }

  rule {
    escalation_delay_in_minutes = 10
    target {
      type = "user_reference"
      id   = var.engineering_lead_user_id
    }
  }
}

resource "pagerduty_service" "production" {
  name                    = "Lumigift Production"
  description             = "Production incidents. Runbook: docs/ops/runbook.md"
  escalation_policy       = pagerduty_escalation_policy.production.id
  alert_creation          = "create_alerts_and_incidents"
  # An acknowledged incident that is not resolved re-triggers after 5 minutes.
  acknowledgement_timeout = "300"
  auto_resolve_timeout    = "null"

  incident_urgency_rule {
    type    = "constant"
    urgency = "high"
  }
}

# Events API v2 integration used by Sentry / the uptime monitor (store the key in the secrets manager).
resource "pagerduty_service_integration" "events_v2" {
  name    = "Events API v2 (Sentry, uptime)"
  service = pagerduty_service.production.id
  type    = "events_api_v2_inbound_integration"
}

output "events_v2_integration_key" {
  description = "Routing key for the Events API v2 integration — store in the secrets manager."
  value       = pagerduty_service_integration.events_v2.integration_key
  sensitive   = true
}

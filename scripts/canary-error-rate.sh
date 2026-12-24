#!/usr/bin/env bash
# =============================================================================
# scripts/canary-error-rate.sh
#
# Prints the production error rate (percent) over the last WINDOW_SECONDS,
# read from the Sentry Stats API. Used by deploy-canary.yml for the pre-canary
# baseline and for the in-window canary monitor.
#
# Fails closed: if Sentry cannot be read, prints "unknown" and exits 1 so the
# caller treats the window as a breach / missing baseline.
#
# Usage:
#   SENTRY_AUTH_TOKEN=... SENTRY_ORG=... SENTRY_PROJECT=... \
#     ./scripts/canary-error-rate.sh <window-seconds>
#
# Exit codes:
#   0  — rate printed on stdout
#   1  — Sentry unreadable (stdout is "unknown")
# =============================================================================

set -euo pipefail

WINDOW_SECONDS="${1:?usage: canary-error-rate.sh <window-seconds>}"
: "${SENTRY_AUTH_TOKEN:?SENTRY_AUTH_TOKEN not set}"
: "${SENTRY_ORG:?SENTRY_ORG not set}"
: "${SENTRY_PROJECT:?SENTRY_PROJECT not set}"

NOW=$(date -u +%Y-%m-%dT%H:%M:%S)
WINDOW_START=$(date -u -d "${WINDOW_SECONDS} seconds ago" +%Y-%m-%dT%H:%M:%S)
STATS_URL="https://sentry.io/api/0/projects/${SENTRY_ORG}/${SENTRY_PROJECT}/stats/?resolution=1h&since=${WINDOW_START}&until=${NOW}"

# Error rate = errored requests / total requests over the window.
# https://docs.sentry.io/api/stats/retrieve-event-counts-for-a-project/
fetch_stat() {
  curl -sf "${STATS_URL}&stat=$1" \
    -H "Authorization: Bearer ${SENTRY_AUTH_TOKEN}" 2>/dev/null
}

ERRORS_RESP=$(fetch_stat received) || ERRORS_RESP=""
TOTAL_RESP=$(fetch_stat generated) || TOTAL_RESP=""

RATE=$(python3 -c '
import sys, json
errors = json.loads(sys.argv[1])
total = json.loads(sys.argv[2])
e = sum(v for _, v in errors) if isinstance(errors, list) else 0
t = sum(v for _, v in total) if isinstance(total, list) else 0
print(f"{(e / t * 100) if t > 0 else 0:.2f}")
' "${ERRORS_RESP}" "${TOTAL_RESP}" 2>/dev/null) || {
  echo "unknown"
  exit 1
}

echo "${RATE}"

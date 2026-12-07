#!/bin/bash
# Service health check (v0.9.7): one command a monitor or an operator
# runs to decide whether the API is healthy. Exits 0 when /health
# reports ok, 1 otherwise (including when the API does not answer).
#
# Usage: API_BASE_URL=http://127.0.0.1:3001 bash apps/api/scripts/health-check.sh
set -euo pipefail
API_BASE_URL="${API_BASE_URL:-http://127.0.0.1:3001}"
BODY="$(curl -sf --max-time 10 "$API_BASE_URL/health" 2>/dev/null || true)"
if [ -z "$BODY" ]; then
  echo "UNHEALTHY: no response from $API_BASE_URL/health"
  exit 1
fi
STATUS="$(printf '%s' "$BODY" | python3 -c "import json,sys; print(json.load(sys.stdin).get('status','?'))" 2>/dev/null || echo '?')"
VERSION="$(printf '%s' "$BODY" | python3 -c "import json,sys; print(json.load(sys.stdin).get('version','?'))" 2>/dev/null || echo '?')"
MIGRATIONS="$(printf '%s' "$BODY" | python3 -c "import json,sys; print(json.load(sys.stdin).get('migrations_applied','?'))" 2>/dev/null || echo '?')"
if [ "$STATUS" = "ok" ]; then
  echo "HEALTHY: version $VERSION, migrations $MIGRATIONS"
  exit 0
fi
echo "UNHEALTHY: status=$STATUS version=$VERSION migrations=$MIGRATIONS"
echo "$BODY"
exit 1

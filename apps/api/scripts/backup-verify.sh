#!/bin/bash
# Backup verification (v0.9.7): prove a database backup can actually be
# restored. Dumps the development database, restores it into a scratch
# database, compares row counts on the tables that matter, then drops
# the scratch database and the dump file.
#
# A backup that has never been restored is assumed to be broken
# (SECURITY.md section 12). This script is the procedure; run it after
# any change to the backup setup and at least monthly. It works on the
# local development database on this VM. Production backups (managed
# Postgres, point-in-time recovery) are Aqib-only and use the same
# verify-by-restore principle — see docs/DISASTER_RECOVERY.md.
#
# Usage: bash apps/api/scripts/backup-verify.sh
#   (from the repo root; reads DATABASE_URL from .env)
# Exit 0 when the restore matches the source; non-zero otherwise.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV_FILE="$REPO_ROOT/.env"
if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: .env not found at $ENV_FILE" >&2
  exit 1
fi
DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2-)"
if [ -z "$DATABASE_URL" ]; then
  echo "ERROR: DATABASE_URL not set in .env" >&2
  exit 1
fi
CHECK_DB="truckingops_backup_check"
DUMP_FILE="$(mktemp /tmp/truckingops-backup-XXXXXX.sql)"
trap 'rm -f "$DUMP_FILE"' EXIT

echo "Dumping development database..."
pg_dump "$DATABASE_URL" --no-owner --no-privileges -f "$DUMP_FILE"
DUMP_SIZE="$(wc -c < "$DUMP_FILE")"
echo "Dump size: $DUMP_SIZE bytes"

echo "Restoring into scratch database $CHECK_DB..."
BASE_URL="${DATABASE_URL%/*}"
psql "$BASE_URL/postgres" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $CHECK_DB" -c "CREATE DATABASE $CHECK_DB" > /dev/null
CHECK_URL="$BASE_URL/$CHECK_DB"
psql "$CHECK_URL" -v ON_ERROR_STOP=1 -q -f "$DUMP_FILE" > /dev/null
trap 'psql "$BASE_URL/postgres" -c "DROP DATABASE IF EXISTS '"$CHECK_DB"'" > /dev/null 2>&1; rm -f "$DUMP_FILE"' EXIT

echo "Comparing source and restored databases..."
FAIL=0
for TABLE in schema_migrations organizations users loads invoices documents audit_logs; do
  SOURCE="$(psql "$DATABASE_URL" -t -A -c "SELECT COUNT(*) FROM $TABLE")"
  RESTORED="$(psql "$CHECK_URL" -t -A -c "SELECT COUNT(*) FROM $TABLE")"
  if [ "$SOURCE" != "$RESTORED" ]; then
    echo "MISMATCH $TABLE: source=$SOURCE restored=$RESTORED" >&2
    FAIL=1
  else
    echo "OK $TABLE: $SOURCE rows"
  fi
done
MIGRATIONS_SOURCE="$(psql "$DATABASE_URL" -t -A -c "SELECT COUNT(*) FROM schema_migrations")"
echo "Migrations applied: $MIGRATIONS_SOURCE"
if [ "$FAIL" -ne 0 ]; then
  echo "BACKUP VERIFICATION FAILED" >&2
  exit 1
fi
echo "BACKUP VERIFIED: restore matches source (dump $DUMP_SIZE bytes)."

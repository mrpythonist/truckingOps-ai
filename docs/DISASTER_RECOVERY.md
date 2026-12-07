# Disaster Recovery

Recovery objectives and procedures (v0.9.7). The objectives below are
targets agreed for the pilot, not measurements — nothing here has been
measured against a production incident, because there is no production
environment yet. Do not quote these numbers as achieved.

## Recovery objectives (targets)

- **RPO (recovery point objective): 24 hours.** Daily database
  backups; at most one day of data is lost in a total-loss event.
  Point-in-time recovery on managed Postgres tightens this once the
  production database exists.
- **RTO (recovery time objective): 4 hours.** From declaring a
  total-loss event to a running API + web on the production host,
  with the latest backup restored and `/health` green.
- **Backups retained:** 30 days (SECURITY.md §12). Encrypted at rest,
  stored separately from the primary data, access restricted to
  Platform Admins and audited.

## What exists today (development VM)

- `apps/api/scripts/backup-verify.sh` — dump, restore to a scratch
  database, compare row counts, drop the scratch database. Verified
  2026-12-07 (restore matches source). Run it after any backup-setup
  change and at least monthly.
- `restore-services.sh` (goal `hidden_files/`) — reinstalls and
  restarts PostgreSQL 16 + Redis 7 + tesseract from the apt cache
  after a VM replacement, then re-provisions the role and databases.
  Exercised repeatedly, most recently 2026-12-07.
- `reprovision-2026-12-04.py` — recreates the `truckingops` role
  (with `CREATEDB`, needed by backup verification) and the
  `truckingops_dev` / `truckingops_test` databases. Reads the password
  from the local `.env` only.
- Migrations 001–047 re-apply cleanly on an empty database
  (`npm run db:migrate`); the migration history is the schema
  recovery path when no backup exists.
- Stale-execution recovery (`services/recoveryService.ts`, hourly
  job + admin endpoint) handles crashed workers without operator
  action.

## Total-loss restore procedure (production, when it exists)

1. Declare the incident (see v0.9.9 incident-response runbook) and
   record the start time.
2. Provision a fresh host / managed database from the production
   runbook (v0.9.9). Do not reuse a host suspected of compromise.
3. Restore the latest verified backup into the new database
   (verify-by-restore: compare row counts as `backup-verify.sh`
   does; a backup that has never been restored is assumed broken).
4. Point the API at the restored database, apply any migrations
   newer than the backup (`npm run db:migrate` is idempotent — it
   applies only pending migrations).
5. Start Redis, the API worker, and the web app; check `/health`
   (200, migrations count matches, queue depths sane).
6. Run the smoke checks in `docs/OPERATIONAL_RUNBOOKS.md`
   (v0.9.9): login, dashboard load, one load read, one invoice read.
7. Notify affected customers with facts (what was lost, what was
   restored, what is still missing) — not reassurance.
8. Write a post-incident review and a dated CHANGELOG entry.

## VM-replacement procedure (this VM, already exercised)

This VM is replaced regularly and wipes everything outside `~`
(including PostgreSQL, Redis, and `/etc`). Recovery is:

1. `bash hidden_files/restore-services.sh` (reinstalls from the apt
   cache, starts the services, re-provisions role + databases).
2. `cd ~/workspace/truckingops-ai/apps/api && npm run db:migrate`
   and `NODE_ENV=test npm run db:migrate`.
3. Re-run the affected test suite (the suite recreates its own data).

Test data is lost with the databases on every replacement; tests
recreate what they need. Do not treat the dev database as durable.

## What is still missing (Aqib-only or v0.9.9)

- Production host, managed Postgres, and backup schedule (Aqib-only).
- Point-in-time recovery (needs managed Postgres).
- Incident-response runbook with contacts and customer-notification
  templates (v0.9.9).
- Secret rotation procedure after a suspected exposure (v0.9.9).
- Measured RTO/RPO from a real restore drill (first drill due
  before the first paying customer).

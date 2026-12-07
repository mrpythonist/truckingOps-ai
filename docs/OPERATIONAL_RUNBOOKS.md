# Operational Runbooks (v0.9.9)

Procedures for running TruckingOps AI. Every command here is one
that exists in the repo or on the VM today; nothing assumes a
production host that does not exist yet. Where a step needs a
production account, it says so (Aqib-only) instead of inventing
one.

## 1. Start and stop (development VM)

Services: PostgreSQL 16 + Redis 7, installed from the apt cache
(`~/workspace/apt-cache`) because VM replacements wipe them.
Restore after a replacement with the goal's
`hidden_files/restore-services.sh`, then re-apply migrations:

```bash
cd ~/workspace/truckingops-ai/apps/api
npm run db:migrate        # migrate-cli up; "No pending migrations" when current
npx tsx --env-file=../../.env src/index.ts   # API on :3001 (NODE_ENV=development)
```

Stop the API by killing its whole process group, not just the
`tsx` wrapper — killing the wrapper leaves the node child
running, and a stray server will steal queue jobs from test
runs (observed 2026-12-07). Start it with `setsid` and kill
with `kill -TERM -<pgid>`, then verify with `curl
http://127.0.0.1:3001/health` (connection refused = down) and
`ps aux | grep "src/index"`.

Health check (script): `apps/api/scripts/health-check.sh`
exits 0 when `/health` reports ok, 1 otherwise. `/health`
reports the platform version, applied migration count, queue
depths, and uptime.

## 2. Deploy a new version (manual, until a deploy target exists)

There is no production host yet, so there is no automated
deploy. When a target exists, the sequence is:

1. Run the deploy workflow (`.github/workflows/deploy.yml`,
   manual dispatch): it lints, typechecks, runs the full API
   suite against Postgres 16 + Redis 7, builds both apps, and
   builds both Docker images. It stops before any deploy step.
2. A required reviewer approves the environment (configure
   reviewers on the GitHub environment first).
3. Deploy the images, then run migrations **before** starting
   the new API: `npm run db:migrate` (or
   `npx tsx src/db/migrate-cli.ts up`). Migrations are
   additive and reversible — see §5.
4. Verify: `health-check.sh`, then `GET /health` shows the new
   `PLATFORM_VERSION` and the expected migration count.
5. Watch the logs for the first minutes (failed jobs land in
   the dead-letter queue; see §6).

Never deploy a version whose full suite is not green. The
push gate still applies: Aqib approves each push to GitHub.

## 3. Back up and restore

- Verify: `apps/api/scripts/backup-verify.sh` — dumps the
  database, restores it into a scratch database, compares row
  counts, drops the scratch database. Last verified 2026-12-07:
  restore matches source (dump 296,880 bytes, 47 migrations).
  The database role needs `CREATEDB` for the scratch database.
- Production backups (managed Postgres point-in-time recovery,
  retention policy) are Aqib-only; the script above is the
  development equivalent, not a production backup.
- Total-loss restore procedure (production, when it exists) is
  in `docs/DISASTER_RECOVERY.md`. RPO 24h / RTO 4h are targets,
  not measurements.

## 4. Roll back a deploy

1. Deploy the previous release's images (same procedure as §2).
2. Roll migrations back to that release's version with
   `migrate-cli.ts down`, once per migration, newest first.
   Each down file is tested: the v0.9.9 rollback drill rolled
   047 + 046 down and back up on the test database
   (hidden_files/rollback-drill-2026-12-07-phase9-v099.ts).
3. Verify: `GET /health` migration count matches the previous
   release; run the smoke checks in §2 step 4.

What cannot be rolled back by a down migration: data deleted
by a migration (none of the 47 migrations delete business
data — they add tables/columns), and any side effects already
sent (emails are log-mode; provider syncs are pull-based).
If a migration has already been superseded by a newer one,
roll back in order, newest first; never skip.

## 5. Queue incidents

- **Jobs stuck waiting / queue depth growing:** check
  `/health` queue depths and the worker logs. If the worker
  process is down, restart the API (the worker runs in-process).
  If jobs fail repeatedly, they land in the dead-letter queue —
  do not delete them; triage in §6.
- **Dead-letter queue:** list with
  `GET /v1/admin/dead-letter-jobs` (Platform Admin). Retry a
  `pending` row once the cause is fixed
  (`POST /v1/admin/dead-letter-jobs/:id/retry`); discard it
  only if the job must never run
  (`POST .../:id/discard`). A retried job that fails again
  creates a NEW row — there is no automatic escalation yet, so
  a row that keeps reappearing is a bug to fix, not a job to
  keep retrying.
- **Stale executions:** `POST /v1/admin/maintenance/recover-stale`
  (Platform Admin, threshold 5–1440 min, default 30) fails
  stuck `running` workflow executions and times out stuck agent
  executions, with audit events. It also runs hourly
  automatically. It never touches `awaiting_approval`.

## 6. Provider outages

Provider calls retry inside the request (`fetchWithRetry`: 3
attempts, 10 s timeout, jittered backoff, `Retry-After`
honoured on 429). A provider that is down for longer than that
fails the operation honestly (502/failed sync run) and the
operation can be retried from the UI or the API. Nothing is
retried forever, and no fake success is recorded.

- **QuickBooks:** a failed sync leaves the sync row `failed`
  with `last_error`; retry from the sync endpoint.
- **Tracking (Samsara/Motive):** a failed sync run leaves the
  connection `connected`; positions already recorded stay.
- **Email:** sync failures leave messages unprocessed; re-sync
  the integration.

## 7. Account incidents

- **Locked out after 5 failed logins:** the account locks for
  15 minutes (429 `RATE_LIMITED` with the unlock time). There is
  no admin unlock endpoint — wait it out, or (Platform Admin,
  direct database access) clear `users.locked_until` and
  `users.failed_login_attempts` for that user and record the
  reason. TOTP failures do not count toward the lockout.
- **Suspected credential leak:** rotate per
  `docs/SECRET_MANAGEMENT.md` and check the audit log.
- **A tenant's data looks wrong:** check the audit log first
  (append-only); tenant isolation is enforced at the query
  level by the session-resolved organization id.

## 8. Disk, database, and host incidents

- **Disk full:** the API logs to stdout (pino JSON) and
  documents live in local storage (`STORAGE_LOCAL_DIR`) in dev.
  Clear old logs first; never delete the Postgres data
  directory.
- **Postgres down:** the API fails startup loudly on an invalid
  config/connection. Restart Postgres, then the API. If the
  data directory is gone (VM replacement), follow
  `docs/DISASTER_RECOVERY.md` — databases are re-provisioned
  and migrations re-applied; business data on this VM is
  dev/test data only.
- **Redis down:** the API starts but the queue is unavailable;
  `/health` reports `queue` as not ok. Restart Redis, then the
  API.

## 9. What to watch (until alerting exists)

No alerting provider is wired. Until one is chosen (Aqib-only),
the monitoring surface is `/health` plus `health-check.sh` on
whatever schedule the host provides, and the admin surfaces:
dead-letter jobs, stale executions, failed sync runs, and the
audit log. Check them after every deploy and at least daily
during a pilot.

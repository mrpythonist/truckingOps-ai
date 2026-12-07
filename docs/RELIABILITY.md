# Reliability Engineering — v0.9.7 (2026-12-07)

Phase 9, version 0.9.7. What was built, what was already there, and
what is still open. Everything below is implemented and tested unless
marked otherwise.

## Retry strategies

- The BullMQ queue already retried jobs (3 attempts, exponential
  backoff from 5 s) before this version; that behaviour is unchanged.
- **New:** every outbound provider call goes through
  `services/httpClient.ts` `fetchWithRetry` (10 s per-attempt timeout,
  3 attempts, exponential backoff with full jitter, `Retry-After`
  honoured on 429 capped at 30 s). Wired into all 9 provider call
  sites: QuickBooks token + API (`qboAdapter.ts`), Samsara/Motive
  fetch + token exchange/refresh (`trackingAdapter.ts`), Motive
  locations (`trackingService.ts`), Gmail/Outlook token + API
  (`emailProviders.ts`). 4xx responses other than 429 are returned
  as-is for the caller's existing error handling; the final 429/5xx
  is returned, not thrown. Tests: `tests/reliability.test.ts`
  (500-then-200, 429-with-Retry-After, 400-no-retry, hung-provider
  timeout).

## Dead-letter queues

- BullMQ has no native DLQ, so the worker records a job in
  `dead_letter_jobs` (migration 047) when it exhausts its attempts,
  with the original type, payload, error, and attempt count, plus an
  audit event (`queue.job.dead_lettered`). The failed set alone is
  capped at 1000 and carries no payload — without this table a
  permanently failed job simply vanished.
- Platform Admin endpoints: `GET /v1/admin/dead-letter-jobs`
  (filter by status), `POST /v1/admin/dead-letter-jobs/:id/retry`
  (re-enqueues the original type + payload as a fresh job; the row
  becomes `retried` with the new job id — if it fails again it lands
  as a NEW dead-letter row), `POST
  /v1/admin/dead-letter-jobs/:id/discard`. Only `pending` rows can be
  retried or discarded (409 otherwise). Tests:
  `tests/reliability.test.ts` (end-to-end with a real forced worker:
  bogus job → DLQ row → list → retry → 409 on second retry →
  discard).

## Workflow recovery

- `services/recoveryService.ts` `recoverStaleExecutions(thresholdMinutes
  = 30)`: marks `workflow_executions` stuck `running` past the
  threshold as `failed`, and `agent_executions` stuck `running` as
  `timed_out`, each with an error explaining the recovery and an audit
  event. It never touches `awaiting_approval` (a human may take
  days) and never deletes or rewrites history.
- Runs hourly via a repeatable BullMQ job
  (`maintenance.recover-stale`, registered on worker start) and on
  demand from `POST /v1/admin/maintenance/recover-stale`
  (Platform Admin, `threshold_minutes` 5–1440). Tests:
  `tests/reliability.test.ts` (stale workflow + agent recovered,
  fresh workflow untouched, audit events written).

## Idempotent actions

- Audit result: 19 routers applied the idempotency middleware
  router-wide before this version; 11 authenticated routers did not
  (coordination, compliance, dispatch, driverCommunication,
  brokerCommunication, paymentFollowups, loadTracking, tracking,
  accounting, intelligence, assistant). All 11 now apply it
  router-wide, matching the established pattern. The middleware
  no-ops without an `Idempotency-Key` header and without a user, so
  read-only POSTs and unauthenticated routes are unaffected.
- Not applied, by design: auth routes (no user exists yet),
  contact-requests (public, no user), document multipart uploads
  (the middleware hashes `req.body` before multer parses it;
  duplicate uploads are deduplicated by SHA-256 in the service
  instead). Tests: `tests/reliability.test.ts` (coordination state
  write replayed: second call returns the stored 200, no second
  version row) and the existing `tests/platform.test.ts` idempotency
  cases.

## Timeout handling

- Provider calls: 10 s per-attempt timeout in `fetchWithRetry`
  (above). The API has no long-polling endpoints; the queue worker
  concurrency is 5. No other timeout was added: database queries run
  against local Postgres and have no timeout configured (a future
  production item — see Open items).

## External API rate-limit handling

- `fetchWithRetry` retries 429s and honours `Retry-After` (above).
  The tracking adapter already threw a specific error on 429; it now
  retries first and only throws when the provider keeps refusing.
  The API's own rate limits (per-account auth, per-IP registration,
  per-organization API) are unchanged from Phase 1.

## Backup verification

- `apps/api/scripts/backup-verify.sh`: dumps the development
  database, restores it into a scratch database, compares row counts
  on `schema_migrations`, `organizations`, `users`, `loads`,
  `invoices`, `documents`, `audit_logs`, then drops the scratch
  database. Verified 2026-12-07: restore matches source (47
  migrations; dump 295,744 bytes). The `truckingops` role needed
  `CREATEDB` for the scratch database; the reprovision script now
  grants it so the next VM replacement keeps working.
- This verifies the procedure on the development database. Production
  backups (managed Postgres, point-in-time recovery) are Aqib-only;
  the same verify-by-restore principle applies — see
  `docs/DISASTER_RECOVERY.md`.

## Disaster recovery procedures

- See `docs/DISASTER_RECOVERY.md`: recovery objectives (targets,
  not measurements), the backup/restore procedure, the
  VM-replacement procedure (already exercised several times this
  week: `restore-services.sh` + `reprovision` + `npm run db:migrate`),
  and the incident-response outline. The full incident-response
  runbook is a v0.9.9 item.

## Service health monitoring

- `/health` (extended in v0.9.6) reports version, migration count,
  queue depths, uptime, and per-dependency status (Postgres, Redis,
  queue); 200 when all are ok, 503 otherwise. Verified live
  2026-12-07 against a running server.
- `apps/api/scripts/health-check.sh`: exits 0 when `/health`
  reports ok, 1 otherwise — the command a monitor or an operator
  runs. Verified live 2026-12-07.

## Open items

- No timeout configured on database queries.
- No alerting provider wired (no PagerDuty/Opsgenie/Sentry alert
  rule); `/health` + `health-check.sh` are the monitoring surface
  until one is chosen (v0.9.9).
- Production backup/restore is Aqib-only (managed Postgres,
  point-in-time recovery, retention policy).
- The retried dead-letter job that fails again creates a new row;
  there is no automatic escalation after N retries of the same job.

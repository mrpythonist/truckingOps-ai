# Production Readiness Review (v0.9.9)

**Verdict: NO-GO for production.** The platform is complete and
verified locally through v0.9.8, but there is no production
environment, no pilot customer, and several Aqib-only items have
not landed. This review lists each item honestly so the go
decision is a checklist, not a feeling.

## Status by item

| # | Item | Status | Evidence / note |
| --- | --- | --- | --- |
| 1 | Production infrastructure | **Not started (Aqib-only)** | No host chosen. The target is documented in the runbooks: Node 24 API + Next.js web, Postgres 16, Redis 7, S3-compatible storage, ClamAV. Dockerfiles exist and are fixed in this version (shared package is now built first); the deploy workflow builds both images in CI. Docker has never run on this VM — image builds are verified only by CI after the workflows are added. |
| 2 | Production database | **Not started (Aqib-only)** | No managed Postgres. Migrations 001–047 are verified reversible (rollback drill 047+046, this version). The migrate CLI works (`up` reports "No pending migrations" when current). Backup/restore is verified on dev (`backup-verify.sh`, 2026-12-07); production point-in-time recovery and retention are Aqib-only. |
| 3 | Secure secret management | **Documented, not provisioned** | `docs/SECRET_MANAGEMENT.md`: inventory, rules, rotation procedures, leak response. No production secret store exists; creating production values is Aqib-only. |
| 4 | Domain configuration | **Not started (Aqib-only)** | No domain. `QBO_REDIRECT_URI` and `MOTIVE_REDIRECT_URI` still default to `localhost:3001` and must be the production origin before any live OAuth flow. |
| 5 | SSL configuration | **Not started (Aqib-only)** | Depends on the host (managed TLS or Let's Encrypt). The app itself terminates nothing; TLS is a reverse-proxy concern. HSTS is not configured in the app. |
| 6 | CI/CD deployment | **Prepared locally** | `ci.yml` is complete (lint, typecheck, API suite on Postgres 16 + Redis 7, shared + agent suites, secrets scan). `deploy.yml` is rewritten in this version: manual dispatch, full verification + Docker image builds, GitHub-environment approval gate, stops before any deploy step. Both workflows are prepared-locally — Aqib adds them via the GitHub web UI (they cannot be pushed via the API). No deploy target exists. |
| 7 | Monitoring and alerting | **Partial** | `/health` (version, migrations, queue depths, uptime) + `health-check.sh` exist and are verified. No alerting provider is wired; `SENTRY_DSN` is config-only, never used by any code. Choosing and wiring an alerting/error-tracking provider is Aqib-only. |
| 8 | Backup verification | **Verified (dev)** | `backup-verify.sh` re-verified 2026-12-07: restore matches source. Production backups are Aqib-only. |
| 9 | Rollback testing | **Verified (test DB)** | Rollback drill 047+046 down and back up, verified 2026-12-07. Procedure in `docs/OPERATIONAL_RUNBOOKS.md` §4. A production rollback has never been exercised (no production). |
| 10 | Operational runbooks | **Done** | `docs/OPERATIONAL_RUNBOOKS.md`: start/stop, deploy, backup/restore, rollback, queue, provider, account, disk/database incidents, what to watch. |
| 11 | Production readiness review | **Done (this document)** | Verdict NO-GO; see below. |

## What must be true before GO

1. A production host + managed Postgres 16 + Redis 7 exist,
   with backups and point-in-time recovery enabled.
2. Production secrets are created in a secret store (never in
   the repo) and injected as env vars; `ENCRYPTION_KEY` and
   `JWT_SECRET` are production-only values.
3. A domain + TLS are live; redirect URIs point at it;
   `QBO_API_BASE_URL` points at production (plus a production
   QuickBooks app review — unverified requirement, see
   `docs/TECHNICAL_RESEARCH.md`).
4. Storage is S3 (or equivalent) and the malware scanner is
   ClamAV — `STORAGE_BACKEND=s3`, `MALWARE_SCANNER=clamav`.
   Until then, documents stay quarantined.
5. An alerting/error-tracking provider is wired (or a
   deliberate decision to run without one for the pilot, with a
   named person watching `/health`).
6. The CI workflows are added via the GitHub web UI and green
   on `main`; the deploy workflow has run its build job
   successfully.
7. A pilot customer exists and the acceptance items are
   actually exercised (v0.9.8 production acceptance testing is
   BLOCKED: 0 interviews, 0 pilots).
8. The four legal pages (privacy, terms, service agreement,
   DPA) have had lawyer review (pending since Phase 8).
9. Gmail verification / CASA assessment is complete before any
   live Gmail integration, and the QuickBooks Online production
   review is complete before any live QuickBooks connection
   (both pre-pilot requirements per ROADMAP).

## Known limitations carried into production planning

- No timeout on database queries; no alerting provider; no
  automatic escalation after repeated DLQ retries.
- PostgreSQL RLS is not enabled (evaluate before the first
  production pilot).
- No breach-list password screening; no automatic agent-budget
  pause at 100%.
- Cost rates are unmeasured (six rates seeded NULL); usage
  summaries report `cost_known: false`.
- The billing adapter is mock-only; real Stripe keys are
  Aqib-only and `STRIPE_MODE` fails startup on any other value.
- The load-test numbers (v0.9.8) are single-VM measurements,
  not a production capacity claim.

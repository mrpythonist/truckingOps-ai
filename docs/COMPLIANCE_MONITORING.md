# Compliance Monitoring Agent (v0.8.1)

The Compliance Monitoring Agent flags expiring or missing driver and vehicle
documents, opens named-owner tasks for them, and assembles audit packs. It
**flags only — it never certifies compliance**. Every flag carries its source
table and row, the rule that fired, and a named human owner; a qualification
file is a checklist of item states, never a verdict. No response in this
module contains the words `verdict` or `compliant`.

## Rules

- **Expiring soon**: a document expiring within 30 days (`EXPIRING_SOON_DAYS`).
  Expired is past today; expiring-soon is today through 30 days out.
- **Missing**: no document row exists for a required kind. A missing flag
  carries **no due date** — inventing one is worse than leaving it blank.
- **Drivers**: CDL (`drivers.cdl_number` / `cdl_expiry`) and medical certificate
  (`drivers.medical_cert_expiry`). A driver with no CDL number flags
  `cdl_missing`.
- **Trucks**: registration, insurance, and annual inspection, all read from
  recorded `compliance_documents` rows. A truck with no row of a required
  kind flags that kind missing.
- **Trailers**: annual inspection only, from recorded rows.
- **Duplicate prevention**: one open task per subject + kind (partial unique
  index, `status = 'open'`). Re-running an evaluation never duplicates an
  open task; the evaluation row reports `tasks_created` and `tasks_existing`.
- **Owner**: the first active Safety-role user in the organisation; if none,
  the user who ran the evaluation.

## Data

Migration 037 (`db/migrations/037_compliance_monitoring.sql`):

- `compliance_documents` — one subject per row (`num_nonnulls(driver_id,
  truck_id, trailer_id) = 1`), kinds `cdl`, `medical_certificate`,
  `drug_test`, `vehicle_registration`, `vehicle_insurance`,
  `annual_inspection`, `other`; `expiry_date` may be null (unknown expiry).
- `compliance_tasks` — kinds `cdl_renewal`, `medical_renewal`, `drug_test`,
  `registration_renewal`, `insurance_renewal`, `inspection_due`,
  `dqf_review`, `audit_preparation`; statuses `open`, `in_progress`,
  `done`, `dismissed`. `done` and `dismissed` are terminal — further moves
  are refused (409).
- `compliance_evaluations` — the flags JSONB of one evaluation run, task
  counts, and per-subject counts, for the audit trail.
- Permissions: adds only `compliance:manage` (Owner + Safety).
  `compliance:view` predates this version (migration 001: Owner, Dispatcher,
  Safety). The Office/AR Clerk holds neither compliance key.

## Endpoints

All under `/v1/compliance`, all tenant-scoped; writes and evaluation require
`compliance:manage`, reads require `compliance:view`.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/evaluate` | Run the evaluation: flags, tasks, evaluation row |
| GET | `/evaluations` | Evaluation history, latest first |
| POST | `/documents` | Record a document (exactly one subject) |
| GET | `/documents` | List documents, filter by subject |
| POST | `/tasks` | Create a manual task |
| GET | `/tasks` | List tasks, filter by status / kind / subject |
| GET | `/tasks/:id` | One task |
| POST | `/tasks/:id/start` | open → in_progress |
| POST | `/tasks/:id/complete` | → done (terminal) |
| POST | `/tasks/:id/dismiss` | → dismissed (terminal) |
| POST | `/tasks/:id/escalate` | Opens a `compliance_flag` exception (severity high) assigned to the named owner; the task stays open — escalation is not resolution |
| GET | `/drivers/:id/qualification-file` | Checklist of item states (present / expired / expiring_soon / missing) — never a verdict |
| GET | `/audit-pack` | Live-computed drivers, trucks, trailers, tasks, open exceptions + disclaimer |

## Agent J — `apps/agents/compliance_agent/`

Pure functions in `rules.py` (`classify_expiry`, `build_flags`,
`dqf_checklist`, `TASK_KIND_FOR_DOCUMENT`, `FLAG_TITLES`) mirror the API
rules; `graph.py` runs gather → evaluate → task → review and ends
`awaiting_approval`, `monitoring`, or `blocked`. Registered in
`apps/agents/main.py` (`POST /agents/compliance/run`); the API catalog
already listed `compliance_monitoring` from the Phase 0 spec.

## Web

`/compliance` (nav: Compliance): open tasks with start / complete / dismiss
actions, a Run evaluation button, and recent evaluations. The page states
plainly that flags are reminders only.

## Verified

- `apps/api/tests/compliance.test.ts` (11) — all pass: evaluation flags
  (expired, expiring-soon, missing) with source, rule, and owner; re-run
  dedupe; clean fleet; document validation + cross-tenant 404; DQF
  checklist with no verdict; task lifecycle incl. 409 on re-complete;
  escalation exception assigned to a Safety user with the task staying
  open; audit pack; evaluation history; Safety-manage / Dispatcher-view /
  Office-403; cross-tenant isolation.
- `apps/agents/tests/test_compliance_agent.py` (10) — all pass; full agent
  suite 114/114 → 124/124 after the new module (Python compliance module
  adds 10; see run log).
- `tests/migrations.test.ts` updated (37 migrations, 51 permissions).
  Migration 037 applied on dev; down/up round-trip verified on
  `truckingops_test`.

## Bugs found by the tests

- **Test helper bugs (2, both in the tests, not the service)**: the
  `seedDriver` / `seedTruck` / `seedTrailer` calls passed the whole test-org
  object where a UUID was expected, and `loginAs` read `body.data.id`
  where the users route returns `{ user }`. Both fixed in the test file.
- **DATE serialisation**: pg returns DATE columns as JS Date objects, which
  JSON-serialise as full timestamps (`2026-11-30T00:00:00.000Z`). The
  service now normalises `due_date` / `issued_date` / `expiry_date` to
  `YYYY-MM-DD` (same issue the dispatch service hit in v0.7.2).

## Known limitations

- Document rows are recorded manually (or by the caller); there is no
  scanner, OCR, or provider sync for CDL / medical / registration /
  insurance documents.
- No reminder mailer: tasks are created, but nothing emails the owner —
  sending would go through the approval flow and the log-mode mailer.
- No regulatory feed: the 30-day window and the required-kinds list are
  configuration, not a live FMCSA rule feed.
- The down migration for 037 removes only `compliance:manage`;
  `compliance:view` predates this version and is left in place.

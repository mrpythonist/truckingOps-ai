# Phase 7 Checklist — Payment, Compliance & Business Intelligence (v0.8.0–v0.8.4)

Objective: expand into additional operational workflows.
Exit criteria: the platform provides additional managed operational
workflows with reliable data access, controlled permissions and
traceable execution.

## v0.8.0 Payment Follow-up Agent — COMPLETE 2026-12-05

- [x] Invoice aging (AR aging report from real due dates and received payments; buckets 0-30, 31-45, 46-60, 60+; not-due and unaged reported separately, never in an overdue bucket; zero-balance invoices excluded).
- [x] Outstanding payment tracking (balance due = total minus received payments, per invoice, in the aging report and the overdue list).
- [x] Overdue invoice identification (`GET /v1/payments/overdue`: past due with a balance, most overdue first; never a delay without a real due date).
- [x] Payment reminder preparation (draft from invoice facts only: invoice number, load number, total, paid, balance, due date, days overdue; recipient from the rate confirmation billing email, falling back to the broker email; 409 without a due date, balance, or billing email; 409 for a duplicate open follow-up of the same kind).
- [x] Follow-up scheduling (`scheduled_for` on the draft; `GET /v1/payments/followups/due` lists drafts scheduled for today or earlier; scheduling is a dated draft, not an automatic send).
- [x] Dispute escalation (follow-up → escalated; invoice → disputed through the status machine; `payment_dispute` exception, severity high, linked to the invoice; note required).
- [x] Accounts receivable reporting (aging report with per-bucket counts and balances plus the invoice rows; invoice page shows the follow-up history and a prepare-draft form).

Verified: `tests/paymentFollowups.test.ts` 11/11; `apps/agents/tests/test_payment_followup.py` 10/10 (full agent suite 114/114); migration 036 applied on dev, down/up round-trip verified on `truckingops_test`; `tests/migrations.test.ts` updated (36 migrations, 50 permissions — 036 adds only `payments:manage`; `payments:view` is from migration 001). Three real bugs found and fixed by the tests (missing `GROUP BY` + invalid `DATE $2` in the aging query; `approvals.subject_type` CHECK missing `payment_followup`; `exceptions.type` CHECK missing `communication_failed` from migration 035). See CHANGELOG [0.8.0] and `docs/PAYMENT_FOLLOWUP.md`. Not done: no live email sending (log-mode only); no automatic sender for scheduled follow-ups; no factoring API; no QuickBooks pull-back.

## v0.8.1 Compliance Monitoring Agent — COMPLETE 2026-12-05

- [x] Driver document tracking (CDL + medical certificate from `drivers.cdl_number/cdl_expiry/medical_cert_expiry`; no CDL number flags `cdl_missing`).
- [x] CDL expiry reminders (expired / expiring within 30 days / missing; expiry flags carry the real expiry as the task due date).
- [x] Medical certification reminders (same expiry classification as CDL).
- [x] Vehicle document monitoring (trucks: registration, insurance, annual inspection; trailers: annual inspection — all from recorded `compliance_documents` rows; a missing row flags missing, never a pass).
- [x] Inspection record tracking (annual inspection rows recorded per truck/trailer; evaluation classifies them like any other document).
- [x] Driver qualification file completeness checks (checklist of item states present / expired / expiring_soon / missing — NEVER a verdict; no response contains `verdict` or `compliant`).
- [x] Compliance task reminders (one open task per subject + kind, partial unique index; re-running an evaluation never duplicates; `done`/`dismissed` are terminal, 409 on further moves).
- [x] Audit document preparation (live-computed drivers, trucks, trailers, tasks, open exceptions + "preparation aid only, not a compliance certification" disclaimer).
- [x] Human escalation (task → `compliance_flag` exception, severity high, assigned to the named owner — first active Safety user, else the caller; the task stays open, escalation is not resolution).

Verified: `tests/compliance.test.ts` 11/11; `apps/agents/tests/test_compliance_agent.py` 10/10 (full agent suite 124/124); `tests/migrations.test.ts` updated (37 migrations, 51 permissions — 037 adds only `compliance:manage`; `compliance:view` is from migration 001). Migration 037 applied on dev, down/up round-trip verified on `truckingops_test`. Web: `/compliance` page (open tasks, run-evaluation button, evaluation history) + nav link. Two real bugs found and fixed by the tests (both in the test helpers: whole-org object passed where a UUID was expected; `loginAs` read `body.data.id` where the users route returns `{ user }`) and one service fix (DATE columns normalised to `YYYY-MM-DD`, same issue as dispatch v0.7.2). See CHANGELOG [0.8.1] and `docs/COMPLIANCE_MONITORING.md`. Not done: no document scanner/OCR/provider sync (documents recorded manually); no reminder mailer (tasks only, sending goes through approval + log-mode mailer); no live regulatory feed (30-day window and required kinds are configuration).

## v0.8.2 Operations Intelligence Agent — COMPLETE 2026-12-05

- [x] Daily operational reports (daily summary: loads by status, revenue, utilization, delayed loads, missing PODs, outstanding invoices, exceptions — all computed live from the database, `computed_from: 'database'`).
- [x] Load performance analytics (load counts by status for the period; delivered and in-transit rollups).
- [x] Revenue analytics (delivered loads by total rate, invoices issued, payments received — sums only, void invoices and non-received payments excluded).
- [x] Truck utilization reporting (trucks assigned to a load overlapping the period / total trucks; 0% with no trucks).
- [x] Delayed load reporting (past delivery date, not yet delivered; loads with no delivery date never delayed; `days_late` in whole days).
- [x] Missing POD reporting (delivered/invoiced/paid loads with no `pod` document; undelivered loads excluded).
- [x] Outstanding invoice reporting (v0.8.0 AR aging computation reused unchanged — same buckets, same totals).
- [x] Operational exception summaries (open exceptions only, by type and severity; resolved/dismissed excluded).

Verified: `tests/intelligence.test.ts` 11/11; `apps/agents/tests/test_ops_intelligence.py` 10/10 (full agent suite 134/134); `tests/migrations.test.ts` updated (38 migrations, 53 permissions — 038 adds `intelligence:view` + `intelligence:generate`). Migration 038 applied on dev, down/up round-trip verified on `truckingops_test`. Web: `/intelligence` page (daily summary, generate form, stored reports) + nav link. Three real bugs found and fixed by the tests (route paths missing the `/intelligence` prefix → 404; `computeAging` imported from the wrong module → 500; missing-POD date boundary comparing a timestamp to midnight → same-day deliveries wrongly excluded). See CHANGELOG [0.8.2] and `docs/OPERATIONS_INTELLIGENCE.md`. Not done: no scheduled daily generation, no email delivery of the summary; utilization is assignment-based only (no miles/hours/dwell); no external benchmark.

## v0.8.3 Natural Language Operations Assistant — COMPLETE 2026-12-05

- [x] Authorized business data retrieval (10-intent catalog; every intent reads only the tenant's own rows with parameterized queries).
- [x] Natural language questions (normalized lowercase match against regex patterns, most specific first; load/invoice status capture the identifier as a bound parameter).
- [x] Structured report generation (answers are structured data — counts, totals, row lists — with a one-sentence deterministic summary; no model call, no API key, $0).
- [x] Source-linked answers (every answer cites `{source_table, row_id}` per row; aggregates cite contributing row ids, capped at 100 with `citations_truncated`).
- [x] Tenant-aware permissions (every query scoped by `organization_id`; per-intent data gates — a caller without the intent's permission gets `rejected` with the permission named, never data).
- [x] Query validation (empty questions refused; injection-looking input — `--`, `/*`, `UNION SELECT`, `DROP TABLE`, `OR 1=1` — refused as `unsupported` before parsing; no raw SQL is ever built from a question).
- [x] Unsupported question handling (structured `unsupported` response with the supported list; every question logged to `assistant_queries` — answered, unsupported, or rejected).

Verified: `tests/assistant.test.ts` 12/12; `apps/agents/tests/test_ops_assistant.py` 10/10 (full agent suite 144/144); `tests/migrations.test.ts` updated (39 migrations, 54 permissions — 039 adds `assistant:ask`). Migration 039 applied on dev, down/up round-trip verified on `truckingops_test`. Web: `/assistant` page (ask box, answer with sources, supported list, history) + nav link. Three real bugs found and fixed by the tests (CDL plural not matching "CDLs" in either parser; `classifyExpiry` object compared to a string so every driver was flagged; rejection test used the Dispatcher, who legitimately holds `invoices:view` since migration 025 — now uses Safety). See CHANGELOG [0.8.3] and `docs/OPERATIONS_ASSISTANT.md`. Not done: 10 intents only, English regex matching (no synonyms, no follow-ups); revenue/utilization answers are for today only, no date-range phrasing.

## v0.8.4 Agent Coordination — COMPLETE 2026-12-05

- [x] Shared workflow state (one versioned value per org/subject/key; optimistic concurrency — stale writes refused 409, stored value untouched).
- [x] Agent handoff rules (pending → accepted → completed, or failed; terminal states refuse moves; handoff must go to a different known agent).
- [x] Cross-agent task management (tasks with agent, subject, payload; claim/complete/fail lifecycle; pending tasks listed per agent).
- [x] Duplicate action prevention (dedupe key unique per org — same key returns the existing task; claiming is atomic, exactly one claimer wins).
- [x] Exception routing (type → role or named user, plus one default route per org; exact type first, then default, then honestly none).
- [x] Workflow recovery (failed execution → NEW running execution linked via `recovered_from_id`; the original stays failed; recovering a running execution refused).

Verified: `tests/coordination.test.ts` 10/10; `apps/agents/tests/test_coordination.py` 6/6 (full agent suite 150/150); `tests/migrations.test.ts` updated (40 migrations, 56 permissions — 040 adds `coordination:view` + `coordination:manage`). Migration 040 applied on dev, down/up round-trip verified on `truckingops_test`. Measurement script `scripts/measure-coordination.ts` (`npm run measure:coordination`): **42/42 checks correct (100.0%) across 12 synthetic scenarios**. Web: `/coordination` page (pending tasks with Claim, pending handoffs with Accept, exception routes) + nav link. One flaky failure on the first run (TOTP window flip in a test login, passed on re-run — the known pre-existing flake, not a coordination regression). See CHANGELOG [0.8.4] and `docs/AGENT_COORDINATION.md`. Not done: no agent graph creates handoffs/tasks automatically yet (the service is the plumbing); role routing assigns the earliest active holder (no round-robin); shared state has no TTL.

## Phase 7 exit criteria — MET 2026-12-05

The platform provides additional managed operational workflows with reliable data access, controlled permissions and traceable execution: payment follow-ups from real invoice facts with approval before any send (v0.8.0); compliance flags with source, rule, and named owner, never a verdict (v0.8.1); daily summaries and analytics computed from the database, never model-generated (v0.8.2); natural-language questions answered only from the tenant's own data, with citations (v0.8.3); and coordination with versioned shared state, deduped tasks, handoffs, exception routing, and linked recovery (v0.8.4).
- [ ] Central execution history

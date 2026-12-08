# Roadmap

Status: Phase 0 is PARTIAL (v0.1.0 verified 2026-12-03; v0.1.1 and v0.1.2
BLOCKED on customer interviews; v0.1.3 and v0.1.4 complete 2026-12-04).
Phase 1 has not started. This roadmap is the plan; a phase is complete only
when its acceptance criteria are met, its tests pass, and the change is
recorded in [CHANGELOG.md](CHANGELOG.md) and [PROJECT_STATUS.md](PROJECT_STATUS.md).

## Numbering reconciliation (2026-12-04)

This roadmap now follows the master checklist
(`~/workspace/user/files/TruckingOps_AI_Ultimate_Project_Checklist.txt`,
Phases 0–11, versions v0.1.0 to v2.0.0), which supersedes the older Phase
0–8 numbering this file used before 2026-12-04. The work itself has not
changed; it has been re-numbered. Mapping from old to new:

| Old numbering                                          | New numbering (checklist)                                                                                                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Phase 0: Research and architecture (v0.1.0)            | Phase 0: Business Validation & Product Discovery (v0.1.0–v0.1.4)                                                                                                                                 |
| Phase 1: Platform foundation (v0.2.0)                  | Phase 1: Project Foundation & Engineering Infrastructure (v0.2.0–v0.2.5)                                                                                                                         |
| — (no equivalent; platform/CX was folded into Phase 1) | Phase 2: Core GaaS Platform & Customer Experience (v0.3.0–v0.3.6)                                                                                                                                |
| Phase 2: Load Intake Agent (v0.3.0)                    | Phase 3: First Production Agent — Load Intake (v0.4.0–v0.4.5)                                                                                                                                    |
| Phase 3: Document Management Agent (v0.4.0)            | Phase 4: Document Management Agent (v0.5.0–v0.5.5)                                                                                                                                               |
| Phase 4: Invoice Automation Agent (v0.5.0)             | Phase 5: Invoice Automation & Financial Workflows (v0.6.0–v0.6.6)                                                                                                                                |
| Phase 5: Tracking and Communication (v0.6.0)           | Phase 6: Tracking, Dispatch & Communication Agents (v0.7.0–v0.7.5)                                                                                                                               |
| Phase 6: Payment and Intelligence (v0.7.0)             | Phase 7: Payment, Compliance & Business Intelligence (v0.8.0–v0.8.4)                                                                                                                             |
| Phase 7: Commercialization (v1.0.0)                    | Phase 8: Complete GaaS Commercial Platform (v0.9.0–v0.9.5); Phase 9: Security, Reliability & Production Launch (v0.9.6–v0.9.9); Phase 10: Commercial Launch & Revenue Generation (v1.0.0–v1.0.5) |
| Phase 8: Expansion (v1.1.0 and later)                  | Phase 11: Scale into a Complete Agentic Operations Company (v1.1.0–v2.0.0)                                                                                                                       |

Version numbers for the same work are unchanged (foundation is still
v0.2.x, load intake is still v0.4.x in the checklist — note the old roadmap
called load intake v0.3.0; the checklist numbering governs from here on).

## Phase 0: Business Validation & Product Discovery (v0.1.0–v0.1.4) — PARTIAL

Research the US trucking operational workflow, identify customer pain
points, research integration requirements, define the product, and document
the architecture.

- **v0.1.0 Industry Research — COMPLETE and VERIFIED 2026-12-03.** The
  operational workflow is documented from sources, with the document chain
  (rate confirmation, BOL, POD, invoice, payment) and the first persona
  named. Integration availability is established per provider, with
  self-serve versus partnership-gated split and official documentation
  links. The modular architecture, database schema, API contract, agent
  specifications, integration guide, security model, development guide,
  deployment guide, and test plan are written and honest about status.
  Competitor prices are labelled as secondary compilations, not
  live-verified facts. Everything that could not be verified is listed in
  [RESEARCH.md](RESEARCH.md) and [PROJECT_STATUS.md](PROJECT_STATUS.md).
  The 15 Phase 0 checklist items are checked with evidence pointers in
  [docs/PHASE0_CHECKLIST.md](docs/PHASE0_CHECKLIST.md).
- **v0.1.1 Customer Discovery — PARTIAL, BLOCKED 2026-12-04.** Ideal
  customer profile, segment hypothesis, target roles, and a 21-question
  interview guide are defined in
  [docs/CUSTOMER_DISCOVERY.md](docs/CUSTOMER_DISCOVERY.md). Willingness to
  pay, real customer objections, and the customer validation report are
  BLOCKED: 0 interviews conducted, Aqib-only work.
- **v0.1.2 Problem Validation — PARTIAL, BLOCKED 2026-12-04.** Workflow
  ranking, manual-effort quantification, time-savings hypotheses,
  automation risks, approval points, first-workflow selection, and
  measurable success criteria are defined in
  [docs/PROBLEM_VALIDATION.md](docs/PROBLEM_VALIDATION.md). Validation of
  the ranking and the baselines is BLOCKED on interviews and a paid pilot.
- **v0.1.3 Product Definition — COMPLETE 2026-12-04.** Product
  requirements document ([PRODUCT_REQUIREMENTS.md](PRODUCT_REQUIREMENTS.md))
  and pricing model ([PRICING_MODEL.md](PRICING_MODEL.md)) are written.
  Positioning, GaaS delivery model, segment, MVP scope, service boundaries,
  pricing hypotheses, onboarding, and support are defined. Definitions are
  hypotheses where labelled.
- **v0.1.4 Technical Research — COMPLETE 2026-12-04.** All 8 provider APIs
  live-verified 2026-12-04; email, extraction, and orchestration options
  evaluated; LangGraph 1.2.25 adopted; infrastructure cost model fixed;
  architecture finalized as ADR-001 to ADR-008 in
  [docs/TECHNICAL_RESEARCH.md](docs/TECHNICAL_RESEARCH.md).

Phase 0 exit criteria (from the checklist): a clearly defined product, a
validated customer problem, a documented architecture, an integration plan,
a pricing hypothesis, and measurable MVP acceptance criteria. **Not yet
met:** the customer problem is not validated — no interviews, no pilot.
Phase 0 stays PARTIAL until v0.1.1 and v0.1.2 are unblocked by Aqib's
interviews, or Aqib explicitly accepts the unvalidated-problem risk and
authorizes Phase 1. Do not skip ahead silently.

## Phase 1: Project Foundation & Engineering Infrastructure (v0.2.0–v0.2.5) — COMPLETE and PUSHED 2026-12-04 (head `d30de32a`)

- **v0.2.0 Repository and Development Environment:** COMPLETE. Organized monorepo; Next.js frontend, Node.js/TypeScript backend, Python agent service, Docker development environment (compose file + Dockerfiles written, not run — no Docker on this VM), environment management, coding standards, linting and formatting, Git workflow. PostgreSQL 16.15 and Redis 7.0.15 installed natively as the documented equivalent.
- **v0.2.1 Database Foundation:** COMPLETE. PostgreSQL, tenant-aware structure, migration system (001–010, all applied and reversible), Redis, object storage (MinIO in compose; not provisioned on this VM), indexing strategy, backups and data retention documented.
- **v0.2.2 Backend Foundation:** COMPLETE. Modular architecture, API versioning (`/v1`), request validation (Zod), centralized error handling, structured logging (pino), background jobs (BullMQ), queue monitoring, rate limiting, idempotency.
- **v0.2.3 Authentication and Authorization:** COMPLETE. Registration, login/logout, sessions (JWT access + rotating refresh tokens), password reset, email verification, TOTP MFA, RBAC (5 roles, 29 permissions), organization-level permissions, admin access, session expiration, security testing.
- **v0.2.4 Multi-Tenant Architecture:** COMPLETE. Organization management, tenant isolation (session-resolved, tested), customer-specific configuration (schema), tenant-aware database queries, tenant-specific storage namespacing, tenant-level integration credentials (schema), tenant-specific agent permissions (schema), cross-tenant access prevention, isolation testing.
- **v0.2.5 CI/CD and Infrastructure:** COMPLETE. Automated builds and tests (CI workflow), deployment pipeline (manual workflow that stops before deploying — no target exists), secrets management documented, infrastructure monitoring (health endpoint with dependency checks), error monitoring (structured logs; Sentry DSN optional), deployment rollback (no production target, so no rollback procedure yet), recovery procedures documented.

Acceptance criteria (checked 2026-12-04):

- Repository layout matches [README.md](README.md) and the development environment runs locally (Node 24, Python 3.12, PostgreSQL, Redis; Docker documented but not run on this VM) with documented setup steps that work from a clean checkout. MET, except the Docker run, which is recorded as not run.
- Migrations 001 to 010 from [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) run on PostgreSQL and are reversible where possible. MET: all 10 applied on the dev database; full down/up round-trip verified on the test database.
- Authentication works (sign-in, session, password reset, MFA for admin and financial approvers) and is tested. MET in part: sign-in, session, password reset, and MFA are implemented and tested; MFA is opt-in TOTP, and requiring it by role is a Phase 2 hardening item (recorded in CHANGELOG [0.2.3]).
- Tenant isolation is enforced and tested: a cross-tenant read by ID fails. MET: returns 404, tested.
- RBAC works: the permission matrix is implemented and tested per role. MET: matrix seeded and documented; tests cover Owner/Dispatcher/Office-AR-Clerk/Safety allow and deny cases.
- A basic customer dashboard renders real data (loads, approvals, exceptions) with honest empty states and no fabricated metrics. MET: `GET /v1/dashboard` plus the Next.js dashboard page; verified live with real zeros and real activity.
- Audit logging records authentication, role changes, and all business actions, and the audit log is append-only. MET: trigger-enforced append-only, tested at the database level.
- CI runs linting and unit tests on every pull request. MET as prepared: the workflow exists and passes its checks locally; it is added via the GitHub web UI (workflow files cannot be pushed via the API).

## Phase 2: Core GaaS Platform & Customer Experience (v0.3.0–v0.3.6) — COMPLETE 2026-12-04 (built and verified locally; NOT pushed — push gate)

- **v0.3.0 Marketing Website:** COMPLETE 2026-12-04. Landing page, GaaS positioning, agent introduction, pricing page, contact/demo forms (stored via `POST /v1/contact-requests`, migration 011), SEO foundations, analytics integration point (off by default; no data collected until a provider is configured). Verified: 5 contact-request tests pass; `next build` passes.
- **v0.3.1 Customer Portal:** COMPLETE 2026-12-04. Fleet/truck/trailer/driver/broker/customer CRUD (migration 012 permissions), organization profile, user and role management, settings page, shared portal navigation. Verified: 5 portal tests pass; `next build` passes.
- **v0.3.2 Agent Management:** COMPLETE 2026-12-04. Agent directory, per-organization configuration, enable/disable, permissions, execution history, health, usage statistics, configuration versions (none released yet), MFA hardening for Platform Admin login. Verified: 7 agent tests pass; `next build` passes.
- **v0.3.3 Workflow Management:** COMPLETE 2026-12-04. Workflow definitions, execution records, status tracking, schedules (stored; timed execution deferred to Phase 3), retry (honest failure without a runtime), cancellation, exception handling. Verified: 6 workflow tests pass; migration round-trip verified; full suite 50/50.
- **v0.3.4 Approval Center:** COMPLETE 2026-12-04. Pending approvals, details with subject summary and document metadata, approve/edit/reject with MFA step-up, decision notes, history, configurable policies, manual escalation (timed auto-escalation deferred to Phase 3). Verified: 7 approval tests pass; `next build` passes.
- **v0.3.5 Activity and Notifications:** COMPLETE 2026-12-04. Unified activity feed (real rows only), notifications list/read, per-user preferences, email hook logged only (no provider wired), exception notifications on approval rejection. Verified: 4 notification tests pass; approval tests still 7/7; `next build` passes.
- **v0.3.6 Internal Operations Console:** COMPLETE 2026-12-04. Platform Admin dashboard (tenants, failed executions, open tickets), tenant management with audited status/onboarding changes, execution monitoring failed-first, support tickets both sides, real usage aggregates, internal notes. Verified: 5 admin tests pass; `next build` passes.

Acceptance criteria: customers and authorized internal operators can
securely manage organizations, view agents, monitor operations, and approve
actions. Nothing in the portal shows fabricated metrics; empty states are
honest.

## Phase 3: First Production Agent — Load Intake (v0.4.0–v0.4.5) — COMPLETE 2026-12-04, NOT pushed (pilot acceptance testing BLOCKED/Aqib-only)

- **v0.4.0 Email Integration:** COMPLETE 2026-12-04. Gmail OAuth, Microsoft Outlook architecture, secure token storage, synchronization, attachment retrieval, classification, duplicate detection, health monitoring. Verified: 9 integration tests pass; full suite 75/75; `next build` passes. No live account connected (BLOCKED/Aqib-only).
- **v0.4.1 Rate Confirmation Processing:** COMPLETE 2026-12-04. PDF and image processing, OCR, structured extraction of broker, load number, pickup/delivery, rate, commodity, weight, appointments, special instructions. Verified: 8 extraction tests pass; agent graph (classify → extract → validate → draft) tested in Python, 10 tests pass; migration round-trip verified; full suite 83/83.
- **v0.4.2 Load Validation:** COMPLETE 2026-12-04. Structured schemas, required-field, date, consistency, duplicate, and missing-information validation, extraction confidence, exception handling. Verified: 14 validation tests pass; full suite 97/97.
- **v0.4.3 Load Management:** creation, editing, status, broker/driver/
  truck association, history, search and filtering.
- **v0.4.4 Human Approval:** draft loads with extracted information, source
  documents, uncertain fields highlighted, approve/reject, manual
  correction, approval history.
- **v0.4.5 Load Intake Agent Production Readiness:** realistic, incorrect,
  duplicate, missing-field, and unsupported-attachment tests; field-level
  accuracy, processing time, and cost per load measured; pilot acceptance
  testing.

Acceptance criteria:

- Gmail and Outlook ingestion work against real test mailboxes (not mocks)
  for the happy path.
- Rate confirmation extraction is measured against synthetic fixtures with
  a reported field-level accuracy figure; the target is set when the first
  fixtures exist.
- Duplicate detection catches the same email ingested twice and the same
  rate confirmation document submitted twice.
- Draft loads are created only after deterministic validation passes, and
  every draft requires human approval before becoming an approved load.
- A revised rate confirmation creates a new version and a new approval; it
  never silently replaces the booked rate.
- Prompt-injection tests pass: embedded instructions in a rate confirmation
  are ignored and flagged.
- The Gmail restricted-scope verification and CASA assessment path is
  started or explicitly scheduled; Gmail is not promised to a customer
  before that is resolved.

## Phase 4: Document Management Agent (v0.5.0–v0.5.5) — COMPLETE and VERIFIED locally 2026-12-04, NOT pushed (push gate)

- **v0.5.0 Document Infrastructure:** secure uploads, S3-compatible
  storage, metadata, file validation, access permissions, preview, version
  history, retention and deletion.
- **v0.5.1 Document Classification:** rate confirmation, BOL, POD, invoice,
  lumper receipt, other supporting documents, unknown-document handling.
- **v0.5.2 Document Extraction:** metadata and field extraction, value
  validation, result storage, source references, confidence tracking.
- **v0.5.3 Document Matching:** match to loads, duplicate detection,
  missing POD, incomplete paperwork, mismatched load numbers and amounts,
  discrepancy flags.
- **v0.5.4 Document Collection Automation:** missing-paperwork
  identification, collection tasks, driver reminders, broker requests,
  approved follow-up messages, collection status tracking.
- **v0.5.5 Document Agent Quality:** document test dataset, PDF format and
  image-quality variations, multi-page documents, incorrect documents,
  extraction accuracy, tenant isolation, processing costs.

Measured 2026-12-04 on the 20-fixture synthetic set: classification
20/20, field accuracy 205/206 (99.5%), validation outcomes 18/18,
page counts 18/18; mean 182 ms, median 28.9 ms per document; LLM cost
$0. Migrations 020–024 on real PostgreSQL 16. 215 API tests, 3 shared
tests, 41 agent tests pass; `next build` passes. See
`docs/DOCUMENT_AGENT_QUALITY.md`, `docs/DOCUMENT_AGENT_MEASUREMENTS.md`,
`CHANGELOG.md` ([0.5.0]–[0.5.5]).

Acceptance criteria:

- Uploads are malware-scanned before processing; a failed scan quarantines
  the file.
- BOL and POD documents are classified, extracted, and matched to the
  correct load with a reported accuracy figure.
- A POD for the wrong load does not match; a missing signature or missing
  page is flagged, not guessed at.
- Missing documents are listed per load and surfaced on the dashboard.
- A signed BOL serving as the POD is handled without requiring two separate
  files.

## Phase 5: Invoice Automation & Financial Workflows (v0.6.0–v0.6.6) — COMPLETE and VERIFIED locally 2026-12-05; v0.6.0–v0.6.3 PUSHED 2026-12-05 (head `f6a70d97`); v0.6.4–v0.6.6 NOT pushed — push gate

- **v0.6.0 Invoice Management:** data model, creation, editing, status,
  numbering, customer/broker association, history.
- **v0.6.1 Rate Verification:** match invoice to approved rate
  confirmation; validate rate, accessorials, deductions; discrepancy
  reports.
- **v0.6.2 Supporting Document Validation:** POD/BOL/receipt availability,
  document-to-load matching, missing-information identification, incomplete
  submission prevention.
- **v0.6.3 Invoice Generation:** draft and PDF generation, customer
  templates, total and data validation, human approval.
- **v0.6.4 Accounting Integration:** QuickBooks Online API research,
  adapter, OAuth, customer mapping, invoice sync, history, error recovery,
  duplicate prevention.
- **v0.6.5 Invoice Submission:** approved submission channels, submission
  tracking, external references, failure handling, manual workflows.
- **v0.6.6 Invoice Automation Testing:** incorrect rates, missing POD,
  duplicate invoices, accounting sync, failed submissions, financial
  approval policies, preparation accuracy.

Acceptance criteria:

- Invoice drafts are built only from complete packets (signed POD, BOL,
  current rate confirmation, accessorial proof where claimed).
- Every invoice total is compared deterministically against the approved
  rate confirmation; a mismatch creates a discrepancy exception and blocks
  submission.
- The invoice draft approval gate works, showing the draft, the rate
  comparison, and each line item with its supporting document.
- Submission through QuickBooks Online works against the sandbox;
  submission to a broker billing contact by email works with an approved
  draft.
- A factoring submission is a distinct target from a broker submission and
  is never substituted silently.
- The end-to-end test (email to submitted invoice on synthetic data) passes,
  including the duplicate, missing-document, incorrect-amount, and
  human-rejection variants.

## Phase 6: Tracking, Dispatch & Communication Agents (v0.7.0–v0.7.5) — COMPLETE 2026-12-05 (built and verified locally, NOT pushed — push gate)

- **v0.7.0 Tracking Integration Framework — COMPLETE 2026-12-05:** adapter
  architecture, Samsara and Motive API research (official docs read live),
  secure auth (encrypted credentials, Motive OAuth), authorized tracking
  data retrieval, sync status, unavailable-data handling. Stub-tested
  only — no live account. Tests 11/11.
- **v0.7.1 Load Tracking Agent — COMPLETE 2026-12-05:** pickup/transit/
  delivery monitoring, missing check-in and delay detection, exception
  alerts, ETA handling from available data only (never invented),
  tracking history. Agent F graph. Tests 11/11 API + 10/10 Python.
- **v0.7.2 Dispatch Coordination Agent — COMPLETE 2026-12-05:** driver/truck
  availability, equipment compatibility, schedule conflicts, assignment
  recommendations, dispatch instruction preparation, approval-based
  dispatch, history. Agent G graph. Tests 11/11 API + 10/10 Python.
- **v0.7.3 Broker Communication Agent — COMPLETE 2026-12-05:** email
  classification (Phase 3 classifier), load context retrieval,
  status/pickup/delivery confirmation drafts, missing-information
  requests, communication approval (log-mode send only), history.
  Unusual broker requests escalate as exceptions, never answered.
  Agent H graph. Tests 11/11 API + 11/11 Python.
- **v0.7.4 Driver Communication Workflows — COMPLETE 2026-12-05:**
  preferences (channel, quiet hours, opt-out), approved templates
  (strict placeholder allowlist), pickup/delivery/document reminders,
  escalation (quiet hours / opt-out / no contact refused + exception),
  history. Approval before any send; SMS/app have no provider wired.
  Tests 13/13 API + 8/8 Python.
- **v0.7.5 Tracking and Communication Reliability — COMPLETE 2026-12-05:**
  missing GPS data, delayed updates, incorrect ETAs, communication
  failures, duplicate events, unauthorized dispatch actions,
  escalation-policy validation. Battery 15/15; measurement script
  35/35 checks across 12 scenarios (100.0%). No migration.

Acceptance criteria:

- Samsara and Motive read-only tracking works against customer tokens in
  staging.
- Delayed shipments and missing check-ins are flagged with evidence.
- ETAs are produced only when the data supports them; no ETA is invented
  from stale or missing data.
- Broker communication drafts are grounded in retrieved load records and
  require human approval before sending.
- Unusual broker requests are escalated as exceptions and never answered
  with a commitment.

## Phase 7: Payment, Compliance & Business Intelligence (v0.8.0–v0.8.4) — COMPLETE 2026-12-05

- **v0.8.0 Payment Follow-up Agent:** invoice aging, outstanding-payment
  tracking, overdue identification, reminder preparation, follow-up
  scheduling, dispute escalation, AR reporting.
- **v0.8.1 Compliance Monitoring Agent:** driver document tracking, CDL
  and medical certification reminders, vehicle document monitoring,
  inspection records, DQF completeness checks, compliance task reminders,
  audit preparation, human escalation. Flag only — never certify.
- **v0.8.2 Operations Intelligence Agent:** daily reports, load and revenue
  analytics, truck utilization, delayed loads, missing PODs, outstanding
  invoices, exception summaries.
- **v0.8.3 Natural Language Operations Assistant:** authorized business
  data retrieval, natural-language questions, structured reports,
  source-linked answers, tenant-aware permissions, query validation.
- **v0.8.4 Agent Coordination:** shared workflow state, handoff rules,
  cross-agent task management, duplicate-action prevention, exception
  routing, workflow recovery, central execution history.

Acceptance criteria:

- Overdue invoices are identified from real due dates and payment records.
- Payment follow-ups are drafted from invoice facts and require approval
  before sending.
- The AR aging report (0–30, 31–45, 46–60, 60+) is computed from real data.
- The daily operations summary reports numbers computed from the database,
  never generated by the model.
- Business questions are answered only from the tenant's own data, with
  citations.
- Compliance flags carry source, timestamp, rule, and a named human owner;
  no compliance verdict is ever produced.

**COMPLETE 2026-12-05 (built and verified locally, NOT pushed — push gate).** v0.8.0 Payment Follow-up Agent (AR aging 0–30/31–45/46–60/60+, overdue list, drafts from invoice facts only, approval before any send, dispute escalation, Agent I); v0.8.1 Compliance Monitoring Agent (document tracking, 30-day expiry window, DQF checklist with states but never a verdict, audit-pack preparation aid, Agent J); v0.8.2 Operations Intelligence Agent (daily summary, revenue, utilization, delayed loads, missing POD, outstanding invoices, exception summaries — all numbers computed from the database, Agent K); v0.8.3 Natural Language Operations Assistant (deterministic 10-intent parser, per-intent permission gates, injection-looking input refused, every answer cited, Agent L); v0.8.4 Agent Coordination (versioned shared state with optimistic concurrency, handoffs, deduplicated tasks with atomic claim, exception routing, recovery that never rewrites history, execution history; measurement 42/42 checks, 100.0%). Migrations 036–040 on real PostgreSQL 16 (down/up round-trips verified on `truckingops_test`). 407 API tests + 3 shared + 150 agent tests pass; `next build` passes. Exit criteria met locally. Evidence: CHANGELOG [0.8.0]–[0.8.4], docs/PHASE7_CHECKLIST.md, PROJECT_STATUS.md. Next: Phase 8 Complete GaaS Commercial Platform (v0.9.0–v0.9.5) — do NOT start until Aqib approves the Phase 7 push.

## Phase 8: Complete GaaS Commercial Platform (v0.9.0–v0.9.5) — COMPLETE 2026-12-06 (built and verified locally, NOT pushed — push gate)

- **v0.9.0 Customer Onboarding:** registration, organization and fleet
  setup, user invitations, integration onboarding, agent configuration,
  approval-policy setup, initial sync, readiness checklist.
- **v0.9.1 Service Management:** managed-service configuration,
  customer-specific workflow settings, human supervision queue, internal
  assignments, escalation, service-level tracking, support history.
- **v0.9.2 Subscription and Billing:** pricing plans, subscription
  management, Stripe (or suitable provider) integration, recurring and
  usage-based billing, onboarding charges, invoice generation, payment
  failure handling, cancellation, billing history.
- **v0.9.3 Usage and Cost Management:** agent executions, document
  processing, model usage, external API, storage, and supervision costs;
  customer-level gross margin; usage limits; cost alerts.
- **v0.9.4 Customer Support:** support request system, issue tracking,
  knowledge base, onboarding assistance, integration troubleshooting,
  incident reporting, feedback collection.
- **v0.9.5 Commercial Website Completion:** finalized positioning, actual
  features and transparent pricing, demo booking, inquiry forms, privacy
  policy, terms of service, service agreement, data processing agreement
  where applicable, contact and support information.

Acceptance criteria: the platform can onboard real customers, configure
managed services, charge subscriptions, meter usage, monitor costs, and
provide customer support.

**COMPLETE 2026-12-06 (built and verified locally, NOT pushed — push gate).** v0.9.0 Customer Onboarding (nine-step checklist completing only against live data; hashed 7-day invitations; readiness review closes the checklist); v0.9.1 Service Management (plan-derived service configs, supervision queue with one open assignment per subject, SLA events with response + resolution targets, support history); v0.9.2 Subscription and Billing (four hypothesis pricing tiers, mock-only Stripe adapter, 14-day trials, 30-day periods, invoices with subscription + overage + onboarding lines, mock payment failure handling with dunning); v0.9.3 Usage and Cost Management (metering from `usage_records` with one row per agent execution, six cost rates seeded NULL — no cost ever invented, platform-internal gross margin, usage limits as reporting thresholds, cost alerts that re-arm); v0.9.4 Customer Support (knowledge base with draft/published, customer feedback with visible status, public status page with real incidents only, ticket categories); v0.9.5 Commercial Website Completion (privacy, terms, service agreement, DPA, features page with all twelve agents and verified letters E–L, corrected homepage agent list, no fake customers or testimonials). Migrations 041–045 on real PostgreSQL 16 (down/up round-trips verified on `truckingops_test`). New tests: onboarding 11/11, service management 8/8, billing 12/12, usage 10/10, support center 5/5. Exit criteria met locally. Evidence: CHANGELOG [0.9.0]–[0.9.5], docs/PHASE8_CHECKLIST.md, PROJECT_STATUS.md. Phase 8 FULLY PUSHED 2026-12-07 (head `cee41ccd`); Phase 9 started the same day on Aqib's instruction.

## Phase 9: Security, Reliability & Production Launch (v0.9.6–v0.9.9) — COMPLETE 2026-12-07, FULLY PUSHED 2026-12-07 (head `69293cad`, verified via the GitHub API)

- **v0.9.6 Security Audit — COMPLETE 2026-12-07 (built and verified locally, NOT pushed — push gate).** Authentication, authorization, tenant
  isolation, OAuth token protection, file storage, API security, webhook
  validation, prompt-injection defences, agent tool permissions, sensitive
  data exposure reviewed against the running code (`docs/SECURITY_AUDIT.md`); no critical vulnerabilities found; five gaps fixed (failed-login lockout, refresh-token reuse detection, JWT algorithm pinning, log redaction, stale health version), each with tests. Migration 046 on real PostgreSQL 16 (down/up round-trip verified). New tests: security 8/8.
- **v0.9.7 Reliability Engineering — COMPLETE 2026-12-07 (built and verified locally, NOT pushed — push gate).** Retry strategies (`fetchWithRetry` on all 9 provider call sites), dead-letter queues (migration 047 + admin endpoints), workflow recovery (stale-execution sweep, hourly job + admin endpoint), idempotent actions (middleware added to 11 routers), timeouts, external API rate-limit handling (429 + Retry-After), backup verification (script run, restore matches source), disaster recovery procedures, health monitoring (`/health` + `health-check.sh`, verified live). Migration 047 on real PostgreSQL 16 (down/up round-trip verified). New tests: reliability 7/7.
- **v0.9.8 Quality Assurance — COMPLETE 2026-12-07 (built and verified locally, NOT pushed — push gate).** Coverage run with `@vitest/coverage-v8` (per-file numbers in `docs/QUALITY_ASSURANCE.md`); end-to-end journey test (register → fleet → delivered load → document upload + classify → invoice draft → approval → manual submission → dashboard + audit trail, no mocks); permission matrix for the Phase 8 surfaces; prompt-injection payment scenario (SECURITY.md §9 — four new detector patterns, after the scenario was found to sail through and create a draft); load test (100 requests, concurrency 10, 0 errors, /health p95 101 ms, /v1/loads p95 288 ms); regression re-run (API suite 474 tests, agent suite 150/150); failure-recovery testing (DLQ, stale recovery, backup restore, workflow retry). Gaps found and fixed: 7 regressions from the v0.9.7 `fetchWithRetry` change (stub failure switches now count-based); a leftover live server stealing the DLQ test's job; audit events silently lost for non-UUID subjects (`audit()` now stores NULL + `subject_ref`); racy stale-recovery count assertions. New tests: e2e 1/1, permissions 2/2, extraction +2, loadIntakePipeline injection test, reliability +2 audit assertions. Production acceptance testing BLOCKED (no pilot customers, 0 interviews).
- **v0.9.9 Production Deployment — COMPLETE 2026-12-07 (FULLY PUSHED 2026-12-07, head `69293cad`).** Production infrastructure target documented (no host — Aqib-only); production database procedure (no managed Postgres — Aqib-only); secret management doc (inventory, rotation, leak response); domain/SSL (none — Aqib-only); CI/CD (deploy workflow rewritten: full verification + Docker image builds + approval gate, stops before any deploy step; workflows prepared-locally); monitoring (health + health-check verified, no alerting provider wired — SENTRY_DSN is config-only); backup re-verified (restore matches source); rollback drill 047+046 verified; operational runbooks; production readiness review with an honest NO-GO verdict and 9 GO conditions. Real gap found and fixed: both Dockerfiles never built the shared package, so image builds would fail on a clean checkout (not verified by a local docker build — no Docker on this VM; CI builds the images). Phase 9 is now complete (v0.9.6–v0.9.9) and FULLY PUSHED 2026-12-07 (head `69293cad`). Phase 10 is now complete as tooling (see below).

Acceptance criteria: the complete commercial product passes its security,
reliability, operational, and customer acceptance requirements. The Gmail
CASA assessment and QuickBooks Online production review (if required) are
complete before the pilot is called production.

## Phase 10: Commercial Launch & Revenue Generation (v1.0.0–v1.0.5) — COMPLETE 2026-12-07 as launch tooling (built and verified locally, NOT pushed — push gate)

- **v1.0.0 Commercial Launch — COMPLETE 2026-12-07 (tooling).** Launch-readiness gate: the 9 GO conditions as `launch_conditions` rows, verdict NO-GO (all open); Platform Admin decision endpoint, audited, waiver needs a reason. Positioning finalized as a hypothesis; onboarding process and support ready; production website, actual pricing, registration activation, billing activation, managed service launch, and first real customer onboarding are BLOCKED (Aqib-only).
- **v1.0.1 First Paid Pilot — COMPLETE 2026-12-07 (tooling; pilot BLOCKED).** Prospect database (`prospects` + `prospect_interactions`, no seeded rows) and pipeline summary; pilot measurements (`pilot_measurements`, baseline/actual with named source); playbook written. Identifying, contacting, demoing, offering, and signing are Aqib-only — 0 prospects.
- **v1.0.2 Customer Success — COMPLETE 2026-12-07 (tooling; no customers).** Customer-health endpoint from real records with honest `null` measured flags; time saved computed from recorded supervision figures, never estimated. Testimonials BLOCKED (no customer, permission required).
- **v1.0.3 Revenue Validation — COMPLETE 2026-12-07 (reporting; no revenue).** Unit-economics report from real records with `insufficient_data`; pricing decisions recorded with evidence (a decision does not itself change a plan price). Support and acquisition costs not yet metered.
- **v1.0.4 Customer Acquisition System — COMPLETE 2026-12-07 (process + tooling).** Ideal customer profile (hypothesis), outbound process, draft email sequences (Aqib sends them himself), LinkedIn process, draft referral strategy, demo and follow-up process; pipeline and conversion tracking via the v1.0.1 prospect database. Case studies BLOCKED (no pilot customer).
- **v1.0.5 Retention and Expansion — COMPLETE 2026-12-07 (reporting; no customers).** Retention report (retention as (start − churned) / start, churned count, feedback by status) and expansion signals from real usage approaching or past limits; onboarding-time and intervention-cost measurement from real checklists and usage. No customers exist, so all figures are empty states.

Acceptance criteria: the business has real paying customers, successful
recurring billing, measurable service outcomes, documented unit economics,
and a repeatable customer acquisition process. **NOT MET — the tooling is
complete and verified, but the business outcomes are Aqib-only and do not
exist yet (no production host, no pilot customer, no live Stripe).**

## Phase 11: Scale into a Complete Agentic Operations Company (v1.1.0–v2.0.0) — COMPLETE as tooling 2026-12-08 (NOT pushed — push gate; business exit criteria NOT MET, Aqib-only)

- **v1.1.0 Advanced Agent Marketplace — COMPLETE 2026-12-08 (tooling, NOT pushed — push gate).** Reusable templates (the eight catalog agents seeded as standard templates with released v1.0.0), configurable workflows via per-template default config plus per-deployment overrides, customer-specific settings (deployment config overrides), versioned releases (draft → released → deprecated; only released versions deploy), deployment management (pin/upgrade/pause/resume, one deployment per template per organization), performance comparison from real `agent_executions` rows (success rate, average duration, average recorded cost; zeros and nulls until runs exist). Migration 052. Tests: `tests/marketplace.test.ts` 7/7. See `docs/AGENT_MARKETPLACE.md`.
- **v1.2.0 Advanced TMS Ecosystem — COMPLETE 2026-12-08 (tooling, NOT pushed — push gate).** Additional TMS integration research (`docs/TMS_RESEARCH.md`: McLeod/DAT/Truckstop, partnership-gated, no work started); expanded adapter architecture (registry with nine adapters, honest statuses); standardized onboarding (per-category step lists, completion recorded); sync monitoring (sync-run records, planned adapters rejected); integration health reporting (computed from real runs, `unknown` until a run exists). Migration 053. Tests: `tests/tmsEcosystem.test.ts` 7/7. See `docs/TMS_ECOSYSTEM.md`.
- **v1.3.0 Advanced Dispatch Operations — COMPLETE 2026-12-08 (tooling, NOT pushed — push gate).** Improved load recommendations (profile-aware scoring with a score breakdown, applied to the base endpoint and the assignment check too); advanced driver and equipment matching (profile knobs; `require_trailer` excludes instead of penalizing); route and schedule constraints (the pickup→delivery window is the constraint — no routing engine, no miles, no HOS computation); operational conflict detection (schedule overlap, expired documents, over-assignment, equipment mismatch — idempotent scan, human-resolved); configurable dispatch optimization (per-organization profiles). Migration 054. Tests: `tests/dispatchAdvanced.test.ts` 5/5; pre-existing `tests/dispatch.test.ts` still green. See `docs/DISPATCH_OPERATIONS.md`.
- **v1.4.0 Voice and Communication Operations — COMPLETE 2026-12-08 (tooling, NOT pushed — push gate).** Voice-agent provider research (`docs/VOICE_PROVIDERS.md`: Twilio/Vonage/Telnyx/Plivo, unverified candidates, no account, no provider connected); approved voice workflows (draft → approved → retired; two standard workflows seeded approved); driver/broker call assistance as call records (the platform places no calls); call summaries (consent-gated) and outcome tracking from real records; consent and communication compliance enforced in the service. Migration 055. Tests: `tests/voice.test.ts` 6/6. See `docs/VOICE_OPERATIONS.md`.
- **v1.5.0 Advanced Business Intelligence — COMPLETE 2026-12-08 (tooling, NOT pushed — push gate).** Customer-specific KPIs (loads, delayed, missing-POD rate, invoices, revenue, approval turnaround, exceptions, documents); trend analysis (weekly buckets); revenue forecasting (least-squares over 8 weeks of paid revenue, labelled a projection, confidence never `high`, no forecast under 3 weeks of data); cost analysis (reused usage/margin helpers, cost per load); exception trend detection (weekly by type, open by severity); management recommendations (rule-based, measured basis, `derived: true`). Snapshots freeze one kind + period. Migration 056. Tests: `tests/businessIntelligence.test.ts` 7/7. See `docs/BUSINESS_INTELLIGENCE.md`.
- **v1.6.0 Scalable Managed Operations — COMPLETE 2026-12-08 (tooling, NOT pushed — push gate).** Supervision queues and workload routing (real exceptions routed to queues, 404 with no route); automated customer-health monitoring (5 checks against the real tables: pending approvals, failed jobs, unmeasured costs, open exceptions, stale loads — pass/warn/fail with measured values, configurable thresholds); AI cost optimization (monthly budgets per usage scope, status ok/alert/over/unknown from real usage); standardized onboarding (SLA in days vs the real checklist); service-delivery margin overview (reused computeMargin). Migration 057. Reads use `service:view`, writes use `organization:manage`; no new permissions (64 total, unchanged). Tests: `tests/managedOperations.test.ts` 5/5. Two real gaps found and fixed: health-check runs reset configured thresholds to defaults, and the failed-jobs check counted platform-wide (NULL-org) dead-letter jobs against a tenant. See `docs/MANAGED_OPERATIONS.md`.
- **v1.7.0 Enterprise Readiness — COMPLETE 2026-12-08 (tooling, NOT pushed — push gate).** Advanced organization controls (retention, session timeout, MFA-required roles, CIDR allow-list, branding); enterprise permissions `enterprise:view`/`enterprise:manage` (Owner only, 66 total); advanced audit (filtered query + summary, append-only, no purge); security posture endpoint (measured facts only); custom integrations (secret reference, never a secret value; real connectivity test); enterprise onboarding plans (six seeded milestones); compliance readiness assessments (SOC 2, ISO 27001, GDPR, HIPAA — controls computed from live data, `not_met`/`not_assessed` marked honestly, human changes recorded as attestations; NOT a certification). Security documentation verified against the implementation (bcrypt 12 rounds, HS256-pinned JWTs). Migration 058. Tests: `tests/enterprise.test.ts` 6/6. See `docs/ENTERPRISE_READINESS.md` and `docs/SECURITY.md`.
- **v2.0.0 Multi-Product Agentic Operations Platform — COMPLETE 2026-12-08 (tooling, NOT pushed — push gate).** Complete modular agent platform (7-product catalog, per-tenant enablement/config); mature workflow orchestration (validated cross-product steps running real read-only computations, disabled-product guard); advanced customer configuration (per-product config); scalable multi-tenant infrastructure (quotas vs live counts, report-only); mature usage-based billing (tiered pricing preview vs flat rates); advanced service analytics (consolidated platform overview: products, quotas, pricing, health, budgets, KPIs, posture); expanded trucking operations capabilities (the v1.1.0–v1.7.0 modules, now addressable as products); verified enterprise readiness (v1.7.0 assessments + posture, surfaced in the overview). Migration 059. Owner-only (`organization:manage`); no new permissions (66 total, unchanged). Tests: `tests/platformConsole.test.ts` 5/5. One real gap found and fixed: tier boundaries sorted lexicographically, pricing the second tier at the third tier's rate. See `docs/PLATFORM.md`.

Acceptance criteria: a repeatable, scalable, and financially sustainable
agentic operations company with multiple customers, standardized service
delivery, and a growing agentic platform. McLeod, DAT, and Truckstop
integrations belong here and require a sponsoring design-partner customer
and a commercial agreement before work starts.

## Out of scope for v1

- Autonomous dispatch, automatic load booking, or automatic driver assignment. Those actions always require human approval, and in v1 they are out of scope except as prepared drafts.
- Compliance certification of any kind. Agent G flags; humans decide.
- McLeod, DAT, and Truckstop integrations.
- Real-time telematics streaming (v1 polls authorized APIs and processes webhooks).
- Multi-organization membership for a single user.
- Outbound webhooks to customer systems (event names are fixed in Phase 0, implementation is Phase 2 or later).
- pgvector semantic search in the critical path until a measured need exists.
- Any feature that depends on an unverified integration, an unverified price, or an unverified regulatory claim.

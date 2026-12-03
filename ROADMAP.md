# Roadmap

Status: Phase 0 complete (v0.1.0, 2026-12-03). Phase 1 is next and has not started. This roadmap is the plan; a phase is complete only when its acceptance criteria are met, its tests pass, and the change is recorded in [CHANGELOG.md](CHANGELOG.md) and [PROJECT_STATUS.md](PROJECT_STATUS.md).

## Phase 0: Research and architecture (complete, v0.1.0)

Research the US trucking operational workflow, identify customer pain points, research integration requirements, define product boundaries, document architecture, define the database design, define the security model, and create the project roadmap.

Acceptance criteria (all met):
- The operational workflow is documented from sources, with the document chain (rate confirmation, BOL, POD, invoice, payment) and the first persona named.
- Integration availability is established per provider, with self-serve versus partnership-gated split and official documentation links.
- The modular architecture, database schema, API contract, agent specifications, integration guide, security model, development guide, deployment guide, and test plan are written and honest about status.
- Competitor prices are labelled as secondary compilations, not live-verified facts.
- Everything that could not be verified is listed in [RESEARCH.md](RESEARCH.md) and [PROJECT_STATUS.md](PROJECT_STATUS.md).
- The 15 Phase 0 checklist items are checked with evidence pointers in [docs/PHASE0_CHECKLIST.md](docs/PHASE0_CHECKLIST.md).

## Phase 1: Platform foundation (next, v0.2.0)

Repository setup, development environment, database and migrations, authentication, tenant management, user roles, basic customer dashboard, audit infrastructure.

Acceptance criteria:
- Repository layout matches [README.md](README.md) and the development environment runs locally (Node 24, Python 3.12, PostgreSQL, Redis, Docker) with documented setup steps that work from a clean checkout.
- Migrations 001 to 010 from [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) run on PostgreSQL and are reversible where possible.
- Authentication works (sign-in, session, password reset, MFA for admin and financial approvers) and is tested.
- Tenant isolation is enforced and tested: a cross-tenant read by ID fails.
- RBAC works: the permission matrix is implemented and tested per role.
- A basic customer dashboard renders real data (loads, approvals, exceptions) with honest empty states and no fabricated metrics.
- Audit logging records authentication, role changes, and all business actions, and the audit log is append-only.
- CI runs linting and unit tests on every pull request.

## Phase 2: Load Intake Agent (v0.3.0)

Email integration, email classification, rate confirmation extraction, document parsing, structured validation, duplicate detection, draft load creation, approval workflow.

Acceptance criteria:
- Gmail and Outlook ingestion work against real test mailboxes (not mocks) for the happy path.
- Rate confirmation extraction is measured against synthetic fixtures with a reported field-level accuracy figure; the target is set when the first fixtures exist.
- Duplicate detection catches the same email ingested twice and the same rate confirmation document submitted twice.
- Draft loads are created only after deterministic validation passes, and every draft requires human approval before becoming an approved load.
- A revised rate confirmation creates a new version and a new approval; it never silently replaces the booked rate.
- Prompt-injection tests pass: embedded instructions in a rate confirmation are ignored and flagged.
- The Gmail restricted-scope verification and CASA assessment path is started or explicitly scheduled; Gmail is not promised to a customer before that is resolved.

## Phase 3: Document Management Agent (v0.4.0)

Document uploads, file processing, OCR and extraction, document classification, load matching, POD validation, missing document detection.

Acceptance criteria:
- Uploads are malware-scanned before processing; a failed scan quarantines the file.
- BOL and POD documents are classified, extracted, and matched to the correct load with a reported accuracy figure.
- A POD for the wrong load does not match; a missing signature or missing page is flagged, not guessed at.
- Missing documents are listed per load and surfaced on the dashboard.
- A signed BOL serving as the POD is handled without requiring two separate files.

## Phase 4: Invoice Automation Agent (v0.5.0)

Invoice preparation, rate verification, document verification, discrepancy detection, approval workflow, submission adapter.

Acceptance criteria:
- Invoice drafts are built only from complete packets (signed POD, BOL, current rate confirmation, accessorial proof where claimed).
- Every invoice total is compared deterministically against the approved rate confirmation; a mismatch creates a discrepancy exception and blocks submission.
- The invoice draft approval gate works, showing the draft, the rate comparison, and each line item with its supporting document.
- Submission through QuickBooks Online works against the sandbox; submission to a broker billing contact by email works with an approved draft.
- A factoring submission is a distinct target from a broker submission and is never substituted silently.
- The end-to-end test (email to submitted invoice on synthetic data) passes, including the duplicate, missing-document, incorrect-amount, and human-rejection variants.

## Phase 5: Tracking and Communication (v0.6.0)

Tracking integrations, load status monitoring, delay detection, broker communication drafts, driver communication workflows, exception management.

Acceptance criteria:
- Samsara and Motive read-only tracking works against customer tokens in staging.
- Delayed shipments and missing check-ins are flagged with evidence.
- ETAs are produced only when the data supports them; no ETA is invented from stale or missing data.
- Broker communication drafts are grounded in retrieved load records and require human approval before sending.
- Unusual broker requests are escalated as exceptions and never answered with a commitment.

## Phase 6: Payment and Intelligence (v0.7.0)

Payment status integrations, overdue invoice monitoring, payment follow-up preparation, operational reporting, natural language business queries.

Acceptance criteria:
- Overdue invoices are identified from real due dates and payment records.
- Payment follow-ups are drafted from invoice facts and require approval before sending.
- The AR aging report (0-30, 31-45, 46-60, 60+) is computed from real data.
- The daily operations summary reports numbers computed from the database, never generated by the model.
- Business questions are answered only from the tenant's own data, with citations.

## Phase 7: Commercialization (v1.0.0)

Customer onboarding, subscription management, usage metering, pricing configuration, customer support, monitoring and operational documentation, pilot deployment.

Acceptance criteria:
- Onboarding takes a customer from sign-up to a connected Gmail or Outlook mailbox and a first approved draft load without engineer intervention.
- Subscriptions (Starter, Growth, Professional, Enterprise) and usage metering work, with cost visibility for administrators and budget alerts at 50%, 80%, and 100%.
- The AWS deployment architecture in [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md) is built, staging is verified, and the production pilot runs with at least one design-partner customer.
- Monitoring, alerting, backups, and restore are tested, including a quarterly restore test.
- The Gmail CASA assessment and QuickBooks Online production review (if required) are complete before the pilot is called production.

## Phase 8: Expansion (v1.1.0 and later)

Additional agents, additional TMS integrations, advanced orchestration, improved autonomy, advanced analytics, enterprise features.

Acceptance criteria are defined when Phase 8 is scoped. McLeod, DAT, and Truckstop integrations belong here and require a sponsoring design-partner customer and a commercial agreement before work starts.

## Out of scope for v1

- Autonomous dispatch, automatic load booking, or automatic driver assignment. Those actions always require human approval, and in v1 they are out of scope except as prepared drafts.
- Compliance certification of any kind. Agent G flags; humans decide.
- McLeod, DAT, and Truckstop integrations.
- Real-time telematics streaming (v1 polls authorized APIs and processes webhooks).
- Multi-organization membership for a single user.
- Outbound webhooks to customer systems (event names are fixed in Phase 0, implementation is Phase 2 or later).
- pgvector semantic search in the critical path until a measured need exists.
- Any feature that depends on an unverified integration, an unverified price, or an unverified regulatory claim.

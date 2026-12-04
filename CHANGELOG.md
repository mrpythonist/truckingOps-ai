# Changelog

All notable changes to TruckingOps AI are documented here. The format is based on Keep a Changelog. Versioning follows semantic versioning: PATCH for bug fixes and small improvements, MINOR for backward-compatible features, MAJOR for breaking architectural or API changes.

## [0.1.4] - 2026-12-04

### Added

- `docs/TECHNICAL_RESEARCH.md`: v0.1.4 technical research. All 8 provider API documentation pages (Gmail, Microsoft Graph, QuickBooks Online, Samsara, Motive, DAT, Truckstop, McLeod) opened and read live on 2026-12-04; authentication requirements and commercial restrictions reviewed; email options evaluated (Gmail API + Microsoft Graph adopted, IMAP deferred, mail re-routing rejected); document extraction options evaluated (layered pipeline: native text → Tesseract → LLM vision → deterministic validation, cloud OCR adapter on fallback); agent orchestration evaluated (LangGraph 1.2.25 adopted, verified live on PyPI; CrewAI and AutoGen rejected with reasons); infrastructure cost model fixed (no numeric estimate claimed — priced estimate deferred to Phase 1); architecture finalized as ADR-001 to ADR-008.

### Verified in this release

- Provider API availability verified live on 2026-12-04 (see `docs/TECHNICAL_RESEARCH.md` §1).
- LangGraph 1.2.25, released 2026-12-01, verified live on PyPI 2026-12-04 (supersedes the 1.2.24 secondary figure from November 2026).

### Known limitations

- QuickBooks Online production-app review requirements remain unverified (the Intuit OAuth guide does not address them). DAT/Truckstop pricing, Samsara/Motive rate limits and plan inclusion, and McLeod Hub terms remain unverified. Document-extraction prices are secondary compilations (October–November 2026), not live-verified. No numeric infrastructure cost estimate exists yet.

## [0.1.3] - 2026-12-04

### Added

- `PRODUCT_REQUIREMENTS.md`: v0.1.3 product requirements document — positioning, managed GaaS delivery model, initial segment, 19-step MVP scope, functional and non-functional requirements, service boundaries, onboarding process, support responsibilities, MVP acceptance criteria, out of scope, open questions and risks.
- `PRICING_MODEL.md`: v0.1.3 pricing hypotheses — Starter $199/month, Growth $499/month, Professional $999/month, Enterprise custom; tier contents, additional revenue (onboarding, usage overage, supervision services), cost-floor rule, validation plan.

### Known limitations

- All prices are hypotheses, not validated rates. Willingness to pay is BLOCKED on customer interviews; no revenue is forecast from these figures.

## [0.1.2] - 2026-12-04

### Added

- `docs/PROBLEM_VALIDATION.md`: v0.1.2 problem validation (PARTIAL). Workflow ranking, manual-effort quantification, time-savings hypotheses, automation risks, required human approval points, first-workflow selection (load-to-invoice, with rationale and validation conditions), and measurable success criteria with measurement methods (baseline and target values TBD pending pilot).

### Known limitations

- PARTIAL: the ranking, effort figures, and time-savings estimates are vendor/secondary claims, not measurements. Validation is BLOCKED on customer interviews and a paid pilot.

## [0.1.1] - 2026-12-04

### Added

- `docs/CUSTOMER_DISCOVERY.md`: v0.1.1 customer discovery (PARTIAL). Ideal customer profile, 10–50 truck segment hypothesis with falsification conditions, target roles and recruitment approach, 21-question interview guide with protocol, repetitive-task and workflow picture from Phase 0 research, existing software and integrations, anticipated objections (labelled hypotheses), and the customer validation report template.

### Blocked

- Willingness-to-pay estimate, real customer objections, and the customer validation report with real data are BLOCKED: 0 interviews conducted, 0 carriers contacted. These are Aqib-only work.

## [0.1.0] - 2026-12-03

### Added

- Phase 0 documentation set (research and architecture only; no code):
  - `README.md`: vision, first persona, load-to-invoice MVP scope, Stage 1 only, stack, planned repository layout.
  - `PROJECT_ARCHITECTURE.md`: modular monolith, service boundaries, LangGraph orchestration with `interrupt()` and `HumanInTheLoopMiddleware`, thread per load, checkpointer, deterministic validation separate from LLM reasoning, multi-tenancy, idempotency, cost and budget controls.
  - `DATABASE_SCHEMA.md`: normalized multi-tenant PostgreSQL schema design for all 30 entities in the specification, with keys, indexes, unique constraints, soft delete, and idempotency keys. Marked DESIGN, not yet migrated.
  - `API_DOCUMENTATION.md`: planned REST API contract for Phase 1. Every endpoint labelled PLANNED.
  - `AGENT_SPECIFICATIONS.md`: Agents A-H with responsibilities, Pydantic-style schemas (`RateConfirmation`, `LoadDraft`, `InvoiceDraft`), tool allowlists and denylists, approval gates, failure behaviour, and cost limits. Agent G is flag-only and must never certify compliance.
  - `INTEGRATION_GUIDE.md`: Gmail, Microsoft Graph/Outlook, QuickBooks Online, Samsara, Motive as self-serve; McLeod, DAT, Truckstop as partnership or contract gated and deferred to Phase 2 and later. Includes the Gmail restricted-scope verification and annual CASA assessment trap.
  - `SECURITY.md`: authentication, RBAC, tenant isolation, encryption, secrets, token protection, input validation, rate limiting, audit logging, secure upload and malware-scan strategy, webhook verification, backups, prompt-injection defences, tool permission restrictions, execution budgets, approval controls.
  - `DEVELOPMENT_GUIDE.md`: planned local development setup, conventions, branching, and testing expectations.
  - `DEPLOYMENT_GUIDE.md`: planned AWS deployment architecture, labelled aspirational.
  - `TESTING_GUIDE.md`: unit, integration, agent, and end-to-end test plan, including synthetic test documents, duplicate, rejection, and timeout scenarios, and prompt-injection tests. No test results claimed.
  - `ROADMAP.md`: Phases 0-8 with acceptance criteria per phase and out of scope for v1.
  - `PROJECT_STATUS.md`: current state, verified versus not verified, known risks, next recommended version.
  - `RESEARCH.md`: Phase 0 research summary with source links and the could-not-verify list intact.
  - `docs/PHASE0_CHECKLIST.md`: the 15 Phase 0 items, all checked, with evidence pointers.
  - `.gitignore`: Node, Python, environment, and build artifact exclusions.

### Verified in this release

- The GitHub repository `mrpythonist/truckingOps-ai` was verified empty on 2026-12-03 (0 commits, no files). There was nothing to preserve or reconcile.
- Environment check on the working VM on 2026-12-03: Node v24.22.1 and Python 3.12.3 present; Docker, PostgreSQL (`psql`), and Redis (`redis-cli`) not installed.

### Known limitations

- No code is implemented. No integration is live. No database exists. No test has run.
- All competitor prices are secondary compilations from September to November 2026, not live-verified on vendor pricing pages. Treat them as directional.
- QuickBooks Online production review requirements, DAT and Truckstop pricing, Samsara and Motive rate limits, and FMCSA primary text were not verified. See `RESEARCH.md` and `PROJECT_STATUS.md`.
- Time and error figures cited in the research (hours saved, revenue missed, rejection costs) are vendor and secondary claims, not independent studies. They are directional only and must not be presented as promised ROI.

### Next

- Aqib decision required before Phase 1: conduct the 10 customer interviews (unblocking v0.1.1/v0.1.2 and completing Phase 0), or explicitly accept the unvalidated-problem risk and authorize Phase 1 (v0.2.0, platform foundation). See `PROJECT_STATUS.md`.
- When authorized, v0.2.0 / Phase 1: platform foundation. See `ROADMAP.md` (Phases 0–11, reconciled to the master checklist 2026-12-04).

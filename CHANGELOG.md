# Changelog

All notable changes to TruckingOps AI are documented here. The format is based on Keep a Changelog. Versioning follows semantic versioning: PATCH for bug fixes and small improvements, MINOR for backward-compatible features, MAJOR for breaking architectural or API changes.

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

- v0.2.0 / Phase 1: platform foundation. See `ROADMAP.md`.

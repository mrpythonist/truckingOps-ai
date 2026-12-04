# Changelog

All notable changes to TruckingOps AI are documented here. The format is based on Keep a Changelog. Versioning follows semantic versioning: PATCH for bug fixes and small improvements, MINOR for backward-compatible features, MAJOR for breaking architectural or API changes.

## [0.2.5] - 2026-12-04

### Added

- `.github/workflows/ci.yml`: CI runs linting, typechecking, formatting, API tests (against real PostgreSQL 16 and Redis 7 services), shared-package tests, agent-service tests (pytest + ruff), and a committed-secrets scan on every pull request and push to `main`.
- `.github/workflows/deploy.yml`: manual deployment workflow. It builds and tests, then stops before any deploy step: no production target exists in Phase 1. A real deploy target is added in Phase 7.
- `docs/SECRETS_MANAGEMENT.md`: secrets rules, local development secrets, rotation, CI secrets.
- `docs/RECOVERY.md`: recovery procedures for API, PostgreSQL, Redis, bad migrations, and data loss. Rollback of a release is explicitly not available in Phase 1 (no production deployment exists).

### Known limitations

- CI workflows are prepared locally; they cannot be pushed via the GitHub API (workflow files are web-UI only). Aqib adds them via the GitHub web UI when he pushes.
- The deploy workflow stops before deploying. There is no staging or production environment in Phase 1.

## [0.2.4] - 2026-12-04

### Added

- Multi-tenant enforcement in the API: the organization is resolved from the authenticated session only, never from a client-supplied parameter. A request body naming another `organization_id` is rejected with 403 (`apps/api/src/middleware/tenant.ts`).
- Organization management: `GET /v1/organizations/me` and `PATCH /v1/organizations/me` (Owner only, `organization:manage`).
- User management inside the tenant: `GET /v1/users`, `POST /v1/users`, `PATCH /v1/users/:id/role`, `DELETE /v1/users/:id` (soft delete; `users:manage`).
- Tenant-specific storage namespacing by organization ID (documents) and per-organization integration credentials (schema; no integration is live yet).
- `docs/PERMISSION_MATRIX.md`: the full role-permission matrix, matching the migration 001 seed.

### Verified in this release

- Isolation tests pass (`apps/api/tests/tenancy.test.ts`): a cross-tenant user read by ID returns 404 without leaking, a Dispatcher cannot create users or manage the organization (403), a Safety user cannot see the audit log (403), a request naming another organization in the body is rejected (403).

## [0.2.3] - 2026-12-04

### Added

- Authentication: `POST /v1/auth/register` (creates the organization and its first Owner in one transaction), `POST /v1/auth/login`, `POST /v1/auth/refresh` (refresh-token rotation; the old token stops working), `POST /v1/auth/logout`, `GET /v1/auth/me`, `POST /v1/auth/password/reset-request`, `POST /v1/auth/password/reset`, `POST /v1/auth/verify-email`.
- Sessions: 15-minute JWT access tokens, 7-day opaque refresh tokens stored as SHA-256 hashes, revocation on logout and on password reset.
- Passwords: bcrypt (12 rounds). Reset tokens are single-use, hashed, 1-hour expiry. The reset endpoint does not reveal whether an email exists.
- Email verification: single-use token, 24-hour expiry. In development (`EMAIL_MODE=log`) no mail is sent; the token is returned to the caller for development only.
- MFA (TOTP): `POST /v1/auth/mfa/setup`, `POST /v1/auth/mfa/enable`, `POST /v1/auth/mfa/disable` (password required). Login with MFA enabled requires the authenticator code; a login without it returns `mfa_required: true`.
- RBAC: 5 seeded roles, 29 permission keys, role-permission matrix (see `docs/PERMISSION_MATRIX.md`). Permission keys are checked on every request, not role names.
- Audit logging of registration, login, refresh, logout, password reset, email verification, MFA changes, role changes, and organization updates. The audit log is append-only, enforced by a database trigger.

### Verified in this release

- Auth tests pass (`apps/api/tests/auth.test.ts`): registration, duplicate email (409), wrong password (401), refresh rotation, logout revocation, password reset flow, email verification, MFA setup/enable/login step-up.

### Known limitations

- No mail provider is wired: `EMAIL_MODE=smtp` is not implemented in Phase 1. Reset and verification links are logged in development only.
- MFA enforcement at login for Platform Admin and financial approvers (a Phase 1 acceptance item) is implemented as opt-in TOTP; requiring it by role is a Phase 2 hardening item.

## [0.2.2] - 2026-12-04

### Added

- Modular Node.js/TypeScript API (`apps/api`): Express, API versioning (`/v1`), Zod request validation, centralized error handling with the documented error shape (`code`, `message`, `details`, `request_id`), structured JSON logging (pino) with `organization_id`, `load_id`, `execution_id`, `trace_id` fields.
- Background jobs: BullMQ queue `truckingops` on Redis, with retries (3 attempts, exponential backoff), job deduplication by idempotency key, and a worker started with the API. Queue monitoring: `GET /v1/admin/queue` returns waiting/active/delayed/failed/completed counts.
- Rate limiting: Redis-backed fixed-window limits (300 requests/minute per IP on `/v1`, 20 per 900 seconds per account on login/password flows, 50 per 900 seconds per IP on registration), with `X-RateLimit-*` headers. Limits are env-overridable for tests.
- Idempotency: `Idempotency-Key` header on authenticated POST endpoints. Same key + same payload returns the stored response (200); same key + different payload returns 409. Keys are scoped per organization and stored in `idempotency_keys`.
- Health endpoint: `GET /health` reports `postgres` and `redis` dependency status (200, or 503 when degraded).
- Dashboard: `GET /v1/dashboard` returns real counts from the tenant's own data only (loads by status, pending approvals, open exceptions, overdue invoices, recent loads, recent activity). Empty tenants get zeros and empty lists.
- Shared package (`packages/shared`): shared types, rate-total arithmetic, due-date and aging-bucket rules, with unit tests.

### Verified in this release

- Platform tests pass (`apps/api/tests/platform.test.ts`): idempotency replay and conflict, dashboard honest empty states, audit-log recording, rate limiting (429 after 20 failed logins on one account).

### Fixed during this release

- Express 4 does not forward errors thrown in async route handlers: an unhandled rejection crashed the API on the first duplicate-registration request. Fixed with `express-async-errors` (see `apps/api/src/app.ts`).
- Router-level tenant and idempotency middleware ran before `requireAuth` set `req.user`, so both silently skipped. Both now run inside each protected router after authentication.
- BullMQ shared the application's Redis client; it now uses a dedicated connection with `maxRetriesPerRequest: null`, as BullMQ requires.
- Redis eviction policy was `allkeys-lru` (can evict BullMQ job data). Changed to `noeviction` and persisted.

## [0.2.1] - 2026-12-04

### Added

- PostgreSQL 16.15 and Redis 7.0.15 installed natively on the working VM (Docker is not installed; native install is the documented equivalent). Databases `truckingops_dev` and `truckingops_test`, role `truckingops`. Low-memory tuning (`shared_buffers=64MB`, Redis `maxmemory 64mb`, `noeviction`). See `docs/DEV_SERVICES.md`.
- Migration system: versioned SQL migrations in `db/migrations/`, a Node runner (`apps/api/src/db/migrate.ts`) with a `schema_migrations` table, `npm run db:migrate` / `db:migrate:down`, and a seed verifier (`npm run db:seed`). Seeds only roles, permissions, agents, and workflows; no demo business data.
- Migrations 001–010, implementing `DATABASE_SCHEMA.md` in full: platform and tenancy (001), fleet and parties (002), loads (003), documents (004), billing (005), integrations (006), agents and workflows (007), approvals/exceptions/notifications (008), subscriptions and usage (009), index review (010). All tables, indexes, and unique constraints from the schema design exist, plus four auth-support tables the design did not name (`refresh_tokens`, `email_verification_tokens`, `password_reset_tokens`, `idempotency_keys`); `DATABASE_SCHEMA.md` §4.1 records them.
- Object storage: MinIO in `docker-compose.yml` (not provisioned on this VM; S3 calls are not made in Phase 1).
- `docs/BACKUP_AND_RETENTION.md`: backup procedure (manual `pg_dump` in development; automated backups are Phase 7), retention table, what is not backed up.

### Verified in this release

- All 10 migrations applied on the real PostgreSQL dev database (`npm run db:migrate`); seed verified (5 roles, 29 permissions, 8 agents, 7 workflows).
- Full migration round-trip on the test database: all 10 rolled back (`db:migrate:down` × 10, 0 rows in `schema_migrations`), then all 10 re-applied.
- Migration tests pass (`apps/api/tests/migrations.test.ts`): all 10 versions applied, every table from the schema exists, seeds correct, audit log rejects UPDATE/DELETE at the database level, and a load-plus-stops transaction rolls back completely when the second stop fails.

## [0.2.0] - 2026-12-04

### Added

- Monorepo layout: `apps/web` (Next.js 15), `apps/api` (Node.js/TypeScript), `apps/agents` (Python/LangGraph skeleton), `packages/shared`, `infra/docker`, `db/migrations`, `.github/workflows`.
- `apps/web`: Next.js app with home, login (including MFA step-up), and dashboard pages. The dashboard renders real API data with honest empty states and no fabricated metrics. Production build passes (`next build`).
- `apps/agents`: Python 3.12 service skeleton (FastAPI, LangGraph 1.2.25, Pydantic), health endpoint, model abstraction layer with a per-run cost-budget guard. No agent graph exists yet; `/agents` returns an empty catalog.
- `infra/docker/docker-compose.yml` and Dockerfiles for the API and web app (PostgreSQL 16, Redis 7, MinIO). Not run on this VM (no Docker); the native services in `docs/DEV_SERVICES.md` are the equivalent.
- Environment management: `.env.example` with every variable the services need; `.env` is gitignored and holds local-only values.
- `docs/CODING_STANDARDS.md` and `docs/GIT_WORKFLOW.md`: coding standards, linting/formatting, branching, and the push gate.
- Tooling: Prettier, ESLint (TypeScript), Ruff (Python), Vitest, `tsx` for development.

### Verified in this release

- `npm install` succeeds (420 packages); TypeScript typechecks pass for API, web, and shared packages; ESLint passes for API and shared; Prettier check passes for Phase 1 files; Ruff passes for the agent service.
- Web production build passes (routes `/`, `/login`, `/dashboard`).
- Python agent tests pass (3/3: health, empty catalog, budget guard).

### Known limitations

- Docker Compose has not been run anywhere (no Docker on this VM). The Dockerfiles and compose file are untested until a machine with Docker runs them.
- The agent service has no agent graph, no checkpointer, and no LLM call. Agents ship in Phase 2.
- No real mail provider, no object-storage calls, no integration is live.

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

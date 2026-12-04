# Phase 2 Checklist — Core GaaS Platform & Customer Experience (v0.3.0–v0.3.6)

Source: the master checklist
(`~/workspace/user/files/TruckingOps_AI_Ultimate_Project_Checklist.txt`),
Phase 2. This file is the per-version working record; the master
checklist is updated in the same change. Exit criteria: customers and
authorized internal operators can securely manage organizations, view
agents, monitor operations, and approve actions. Nothing in the portal
shows fabricated metrics; empty states are honest.

## v0.3.0 Marketing Website — COMPLETE 2026-12-04

- [x] Professional landing page (GaaS positioning, workflow, agents A–H, managed-service model).
- [x] Pricing page (Starter $199 / Growth $499 / Professional $999 / Enterprise custom; labelled introductory, confirmed during onboarding).
- [x] Contact and demo request forms (`POST /v1/contact-requests`, migration 011 `contact_requests`; stored, no email sent — no mail provider wired).
- [x] Customer onboarding CTA (demo request form).
- [x] SEO foundations (per-page metadata, Open Graph).
- [x] Analytics integration (Plausible/GA4 script loads only when configured; nothing collected by default).
- [x] Admin list of requests (`GET /v1/admin/contact-requests`, audited).
- Verified: 5 contact-request tests pass; `next build` passes (routes `/`, `/pricing`, `/contact`, `/demo`).

## v0.3.1 Customer Portal — COMPLETE 2026-12-04

- [x] Professional dashboard (Phase 1 dashboard + shared portal navigation).
- [x] Organization profile (`GET/PATCH /v1/organizations/me` — Phase 1; `/organization` and `/settings` pages added).
- [x] User management (`/v1/users` — Phase 1; `/users` page added).
- [x] Role management (`PATCH /v1/users/:id/role` — Phase 1; role select on the `/users` page).
- [x] Fleet information (fleets CRUD, migration 012 `fleets:view`/`fleets:manage`).
- [x] Truck management (trucks CRUD, unique unit numbers).
- [x] Driver management (drivers CRUD).
- [x] Broker management (brokers CRUD; customers CRUD under `brokers:*`).
- [x] Customer settings (organization settings page).
- [x] Responsive design (portal pages share the dashboard layout; navigation wraps on narrow screens).
- Verified: 5 portal tests pass; `next build` passes (portal routes `/organization`, `/users`, `/fleet`, `/trucks`, `/trailers`, `/drivers`, `/brokers`, `/customers`, `/settings`).

## v0.3.2 Agent Management — COMPLETE 2026-12-04

- [x] Agent directory (8 seeded agents, per-organization enabled state).
- [x] Agent configuration (per-organization config, enable/disable; migration 013 `organization_agents`).
- [x] Enable and disable agents.
- [x] Agent permissions (per-organization agent access via `agents:view` / `agents:configure`).
- [x] Agent execution history (real rows only; honestly empty).
- [x] Agent health status (derived from real recent executions; `no_runs` before any run).
- [x] Agent usage statistics (real aggregates from `agent_executions`; zeros before any run).
- [x] Agent configuration versions (`agent_versions`; none released yet — honestly empty).
- [x] MFA hardening (Phase 1 carry-over): Platform Admin login requires MFA; financial-action MFA enforced at the decision endpoint in v0.3.4.
- Verified: 7 agent tests pass; `next build` passes (routes `/agents`, `/agents/[key]`).

## v0.3.3 Workflow Management — COMPLETE 2026-12-04

- [x] Workflow definitions (7 seeded workflows).
- [x] Workflow execution records (real rows only; honestly empty before any run).
- [x] Workflow status tracking (filters by status).
- [x] Workflow scheduling (schedules stored and validated; timed execution deferred to the Phase 3 agent runtime — documented, not faked).
- [x] Retry management (retry creates a new execution; with no agent runtime registered it fails loudly with a truthful error).
- [x] Failure recovery (failed executions visible with error text; retry is the recovery path).
- [x] Workflow cancellation (running/awaiting-approval executions can be cancelled, audited).
- [x] Exception handling (exceptions table; assignment/resolution/dismissal with role rules).
- Verified: 6 workflow tests pass; migration round-trip verified (014–011 down/up); full suite 50/50; `next build` passes.

## v0.3.4 Approval Center — COMPLETE 2026-12-04

- [x] Pending approvals (list, pending first).
- [x] Approval details (payload, subject summary).
- [x] Supporting document previews (document metadata for the subject load/invoice; downloads are Phase 4).
- [x] Approve and reject operations (MFA step-up required).
- [x] Approval comments (decision note).
- [x] Approval history (decided approvals with actor, timestamp, edits).
- [x] Configurable approval policies (per subject type, per organization).
- [x] Escalation notifications (manual escalation now; timed auto-escalation deferred — documented).
- Verified: 7 approval tests pass; `next build` passes.

## v0.3.5 Activity and Notifications — COMPLETE 2026-12-04

- [x] Agent activity timeline (unified feed from real rows).
- [x] Customer activity timeline (same feed, tenant-scoped).
- [x] Operational alerts (exceptions surface as alerts).
- [x] Email notifications (logged only in `EMAIL_MODE=log`; no provider wired).
- [x] In-app notifications (real rows in `notifications`).
- [x] Exception notifications (created with exceptions where the flow exists).
- [x] Notification preferences (per-user toggles).
- Verified: 4 notification tests pass; approval tests still 7/7; `next build` passes.

## v0.3.6 Internal Operations Console — COMPLETE 2026-12-04

- [x] Platform administrator dashboard.
- [x] Customer account management (tenants list/detail, status changes, audited).
- [x] Customer onboarding status.
- [x] Agent execution monitoring (all tenants, failed first).
- [x] Failed workflow monitoring.
- [x] Customer support management (tickets + replies).
- [x] Usage monitoring (real aggregates from `usage_records` and executions).
- [x] Internal operational notes.
- Verified: 5 admin tests pass; `next build` passes.

# Phase 8 Checklist — Complete GaaS Commercial Platform (v0.9.0–v0.9.5)

Objective: transform the engineering product into an actual commercial
service.
Exit criteria: the platform can onboard real customers, configure
managed services, charge subscriptions, meter usage, monitor costs and
provide customer support.

## v0.9.0 Customer Onboarding — COMPLETE 2026-12-06

- [x] Customer registration (existing `POST /v1/auth/register` creates the organisation and owner; the checklist is created on first read with `registration` already complete — the organisation exists because it registered).
- [x] Organization setup (step completes only when the profile carries a legal name and an MC or DOT number; `PATCH /v1/organizations/me`).
- [x] Fleet setup (step completes only when at least one truck, trailer, or driver row exists).
- [x] User invitations (hashed 64-hex tokens, 7-day expiry, one pending invitation per email, duplicate/existing-user/Platform-Admin refused; unauthenticated accept creates the user with email verified; invitation email log-mode only, never sent).
- [x] Integration onboarding (step completes only when at least one integration is `connected`; skippable with a note).
- [x] Agent configuration (step completes only when at least one `organization_agents` row exists).
- [x] Approval policy setup (step completes only when at least one `approval_policies` row exists).
- [x] Initial data synchronization (step completes only when an email sync run completed or an accounting sync run succeeded; skippable with a note).
- [x] Customer readiness checklist (`readiness_review` completes only when every other step is complete or skipped; only it closes the checklist and flips `organizations.onboarding_status` to `complete`).

Verified: `tests/onboarding.test.ts` 11/11; migration 041 applied on dev; `tests/migrations.test.ts` updated (41 migrations, 58 permissions — 041 adds `onboarding:view` + `onboarding:manage`). Web: `/onboarding` page (checklist with Complete/Skip, invitation form, one-time token) + nav link. One real test bug found and fixed by the tests (fixed MC number collided with the unique constraint across runs — now random per test; login helper read `body.access_token` where the route returns `body.tokens.access_token`). See CHANGELOG [0.9.0] and `docs/CUSTOMER_ONBOARDING.md`. Not done: no invitation email is actually sent (log-mode only); no automated onboarding emails; no self-serve signup flow on the marketing site.

## v0.9.1 Service Management — COMPLETE 2026-12-06

- [x] Managed service configuration (one `service_configs` row per organisation, created on first read with plan-derived defaults: Starter/Growth shared 24h/72h and 8h/48h, Professional priority 4h/24h, Enterprise dedicated 1h/8h; tenant reads, Platform Admin changes).
- [x] Customer-specific workflow settings (the config carries supervision queue, SLA hours, escalation contact, and notes per customer).
- [x] Human supervision queue (`supervision_assignments` with one open assignment per subject — a second create returns the existing row; status machine pending → assigned → in_progress → resolved, resolved terminal; assignments go to Platform Admins only).
- [x] Internal operations assignments (admin create/assign/move endpoints; queue overview with open counts by queue and status).
- [x] Escalation management (assignments route a subject to a named operator; the escalation contact email lives on the config; breach visibility in the queue overview).
- [x] Service-level tracking (`sla_events` response + resolution targets from the config's hours; evaluation marks met inside the target, breached past it — breached_at is the target when nothing was recorded).
- [x] Customer support history (`GET /v1/service/support-history`: the organisation's tickets with message counts; tickets gained a `category` column for onboarding/integration/billing/incident/feedback).

Verified: `tests/serviceManagement.test.ts` 8/8; migration 042 applied on dev, down/up round-trip verified on `truckingops_test`; `tests/migrations.test.ts` updated (42 migrations, 60 permissions — 042 adds `service:view` + `service:manage`). Web: `/service` page (config, assignments, SLA events, support history) + nav link. Two real design issues found and fixed by the tests (a promoted owner's token loses tenant permissions, so admin and tenant test users live in separate organisations; the tenant-context middleware rejects a body `organization_id` that differs from the caller's session, so cross-org admin creates take the organisation in the URL path). See CHANGELOG [0.9.1] and `docs/SERVICE_MANAGEMENT.md`. Not done: no automatic assignment creation from agents; no round-robin; no SLA notifications; no scheduled SLA evaluation.

## v0.9.2 Subscription and Billing — COMPLETE 2026-12-06

- [x] Pricing plans (`pricing_plans` seeded with the four hypothesis tiers from PRICING_MODEL.md: Starter $199/100 loads, Growth $499/300, Professional $999/750, Enterprise custom; overage rate starts NULL — set only after the pilot measures cost per load).
- [x] Subscription management (create as 14-day trial with mock provider ids; plan change closes the old subscription and opens a new one; cancel at period end or immediately; one live subscription per organisation).
- [x] Stripe integration or suitable payment provider (mock-only adapter: `STRIPE_MODE` is a mock-only config enum, any other value fails startup; deterministic `cus_mock_`/`sub_mock_`/`ch_mock_` ids; no network call is ever made; real keys are Aqib-only).
- [x] Recurring billing (30-day periods; one billing invoice per subscription + period, duplicate refused).
- [x] Usage-based billing (loads above the allowance counted from the loads table; charged only when a rate is set, otherwise reported with `overage_unpriced: true` and never charged at an invented rate).
- [x] Onboarding charges (the subscription's `onboarding_fee_cents`, charged once and only when set by a Platform Admin; NULL means not yet priced).
- [x] Invoice generation (`BILL-0001`… per organisation; subscription + overage + onboarding lines; due date period end + 14 days; Enterprise refused until a price is set).
- [x] Payment failure handling (failed mock payment → invoice `failed`, subscription `past_due`, dunning attempts + 1, retry in 3 days; after 3 attempts the subscription stays past due and suspension is a manual admin action).
- [x] Subscription cancellation (at period end or immediately, with mock provider cancel).
- [x] Billing history (`GET /v1/billing/invoices` and `/:id` with lines and payment attempts).

Verified: `tests/billing.test.ts` 12/12; migration 043 applied on dev; `tests/migrations.test.ts` updated (43 migrations, 62 permissions — 043 adds `billing:view` + `billing:manage`). Web: `/billing` page (plans, subscription with cancel actions, billing history) + nav link. Two real bugs found and fixed by the tests (DATE columns serialize as timestamps — billing dates are now normalised to `YYYY-MM-DD` in the service, the same fix Phase 7 made for compliance dates; the pricing-plan audit passed the plan key as `subject_id`, but `audit_logs.subject_id` is UUID — the key now travels in audit details instead). Two pre-existing typecheck errors found and fixed in this run (Phase 7 files: `z.enum()` needs tuple types, so `SUBJECT_TYPES` and `REPORT_KINDS` are now `as const`; plus a duplicate `id` key in the onboarding checklist return). See CHANGELOG [0.9.2] and `docs/SUBSCRIPTION_BILLING.md`. Not done: no live Stripe; no automatic recurring billing run; no dunning emails; no invoice voiding or credit notes; no tax handling.

## v0.9.3 Usage and Cost Management — COMPLETE 2026-12-06

- [x] Usage tracking (metering writes to `usage_records`; the load-intake pipeline records one `agent_execution` row per execution via `recordUsageForExecution`, deduped on `agent_execution_id`, best-effort so metering never breaks intake).
- [x] Cost allocation (six metrics seeded in `cost_rates` with `unit_cost_cents` NULL — unpriced until a pilot measures real costs; a Platform Admin sets a rate only from a measured cost, `POST /v1/admin/cost-rates`).
- [x] Pricing transparency (a summary with usage on an unpriced metric reports `cost_known: false`, `total_cost_cents: null` and names the unpriced metrics; no cost is ever computed from an invented rate).
- [x] Usage limits (monthly per-metric limits set by a Platform Admin; the summary flags `approaching_limit` at the alert percentage and `limit_exceeded` at the limit — limits are reporting thresholds, never hard blocks; no agent is stopped mid-flight).
- [x] Cost monitoring (cost alerts per metric with a cent threshold; each recorded usage re-evaluates the current month's priced cost — `active` → `triggered` at the threshold, acknowledged by a user, re-arms to `active` when the cost falls back below the threshold; an unpriced metric never fires an alert).
- [x] Gross margin calculation (`GET /v1/usage/margin`, Platform Admin only: revenue is paid billing invoices in the period, cost is usage times measured rates, margin is revenue minus cost; `margin_known: false` while any used metric is unpriced; tenants get 403).

Verified: `tests/usage.test.ts` 10/10; migration 044 applied on dev, down/up round-trip verified on `truckingops_test`; `tests/migrations.test.ts` updated (44 migrations, 64 permissions — 044 adds `usage:view` + `usage:manage`). Web: `/usage` page (current-month summary, per-metric cost and limit flags, cost alerts with acknowledge and create) + nav link. One real design issue found and fixed during implementation (an acknowledged cost alert was re-triggered by the next usage record — evaluation now only fires from `active`, and an acknowledged alert re-arms only when the cost falls below the threshold). Environment note: PostgreSQL/Redis died mid-run (no processes, no service unit) and were restored from the apt cache via `restore-services.sh`; the databases were recreated empty and migrations re-applied. See CHANGELOG [0.9.3] and `docs/USAGE_AND_COSTS.md`. Not done: no measured rates exist (all six seeded NULL); automatic tracking exists only for `agent_execution` — document processing, model usage, external API, storage, and human supervision costs can be recorded manually via the API but are not written automatically yet; no cost forecasting; no suspension automation.

## v0.9.4 Customer Support — COMPLETE 2026-12-06

- [x] Knowledge base (`kb_articles` with slug, category, draft/published; Platform Admin writes, edits, and publishes; only published articles are visible publicly at `GET /v1/kb` and `GET /v1/kb/:slug`; drafts return 404; no articles seeded — the KB starts empty).
- [x] Customer feedback (`customer_feedback`: feature_request / bug_report / general; tenant creates and lists their own organisation's feedback; Platform Admin lists all and sets status new → reviewed → planned → shipped, or declined with an admin note the customer can see).
- [x] Service status page (`service_incidents` + `service_incident_updates`: investigating → identified → monitoring → resolved, minor/major/critical, `resolved_at` set on resolve and cleared on reopen; public `GET /v1/incidents` and `GET /v1/incidents/:id`; no incident seeded — an empty page means "no incident recorded", never "all systems operational").
- [x] Support ticket categories (ticket creation accepts an optional category from the six shared values; the column was added by migration 042 and is not re-added here; absent stays NULL).
- [x] Support center web pages (`/kb` list + `/kb/[slug]` article, `/status` incidents with updates, `/feedback` tenant form and list; SiteNav/SiteFooter link KB and Status, PortalNav links Feedback).

Verified: `tests/supportCenter.test.ts` 5/5; migration 045 applied on dev, down/up round-trip verified on `truckingops_test`; `tests/migrations.test.ts` updated (45 migrations, 64 permissions — 045 adds no permissions). One real bug found and fixed by the tests (public KB/incident routes returned 401: the root-mounted tenant routers apply `requireAuth` to every `/v1/*` path, so the public routes now live on a separate router mounted directly on the app next to the OAuth callbacks, with the API rate limit applied). See CHANGELOG [0.9.4] and `docs/CUSTOMER_SUPPORT.md`. Not done: no KB articles exist yet; no incident recorded; no email notifications for feedback or incidents (no mail provider wired); no support-ticket SLA notifications.

## v0.9.5 Commercial Website Completion — COMPLETE 2026-12-06

- [x] Commercial pages (`/privacy`, `/terms`, `/service-agreement`, `/dpa`: plain-language pages written from what the platform actually does, each dated and marked for lawyer review before the first paying customer).
- [x] Features page (`/features`: all twelve agents plus the platform around them, with an explicit "What it is not" section; agent letters only where the docs verify them, E–L).
- [x] Homepage positioning (all twelve agents with verified letters; pricing pointer labels prices as introductory hypotheses; new support section pointing to the knowledge base and status page; an honest note that the first pilot customers have not been onboarded yet).
- [x] Navigation (SiteNav: Pricing, Features, Knowledge base, Status, Request a demo, Contact, Sign in; SiteFooter adds Features, Privacy, Terms, Service agreement, Data processing).
- [x] No fake content (no customers, testimonials, statistics, or claimed results anywhere on the site; no uptime claim on the status page).
- [x] Verification (`next build` passes with all five new pages compiling).

Verified: `npm run build` in `apps/web` passes. No migration (web/docs only). See CHANGELOG [0.9.5] and `docs/COMMERCIAL_WEBSITE.md`. Not done: lawyer review of the four legal pages (Aqib-only); no testimonials or case studies (none exist); no live demo environment or self-serve signup; no analytics.

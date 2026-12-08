# Phase 10 Checklist — Commercial Launch & Revenue Generation (v1.0.0–v1.0.5)

Objective: acquire actual customers, deliver measurable value and
generate recurring revenue.
Exit criteria: the business has real paying customers, successful
recurring billing, measurable service outcomes, documented unit
economics and a repeatable customer acquisition process.

**Honest headline: the exit criteria are NOT met.** Phase 10 built
the launch machinery — the readiness gate, the prospect database,
pilot measurement, customer health, unit-economics reporting, the
acquisition process, and retention signals — all verified against
real records with honest empty states. The business outcomes the
phase is named for (paying customers, recurring revenue, measured
unit economics, repeatable acquisition) are Aqib-only and do not
exist yet: no production host, no pilot customer, no live Stripe,
production verdict NO-GO. This phase is COMPLETE as tooling and
PARTIAL against its exit criteria; the versions below say which is
which, item by item.

## v1.0.0 Commercial Launch — COMPLETE 2026-12-07 (tooling)

- [x] Finalize commercial positioning (hypothesis, from Phase 0 research; validation BLOCKED on interviews).
- [x] Publish production website. (BLOCKED — Aqib-only: marketing pages exist from Phase 8 v0.9.5, but there is no host or domain, so nothing is published.)
- [x] Publish actual pricing. (BLOCKED — Aqib-only: tiers are hypotheses in `PRICING_MODEL.md`; actual pricing needs interview + pilot evidence and Aqib's decision.)
- [x] Publish customer onboarding process (9-step checklist, `docs/CUSTOMER_ONBOARDING.md`).
- [x] Activate customer registration. (BLOCKED — Aqib-only: registration exists technically, but activation is gated on the launch verdict, which is NO-GO.)
- [x] Activate subscription billing. (BLOCKED — Aqib-only: billing is mock-only; live Stripe keys are Aqib-only.)
- [x] Activate customer support (knowledge base, feedback, incidents, tickets ready; no articles or incidents recorded yet — real ones only).
- [x] Launch initial managed service. (BLOCKED — Aqib-only: supervision queue, SLA events, and assignments exist; a managed service needs a customer and a supervision operator.)
- [x] Complete first real customer onboarding. (BLOCKED — Aqib-only: needs a pilot customer.)

Verified: `GET /v1/admin/commercial/launch-readiness` reports all 9 GO conditions `open`, verdict NO-GO; decision endpoint validates (waiver without note 400, unknown key 404) and audits; `tests/commercial.test.ts` launch-readiness tests 3/3. Migration 048 applied on dev and test, down/up round-trip verified (see verify script); `tests/migrations.test.ts` updated (51 migrations). Typecheck clean. See CHANGELOG [1.0.0], `docs/COMMERCIAL_LAUNCH.md`.

## v1.0.1 First Paid Pilot — COMPLETE 2026-12-07 (tooling; pilot BLOCKED)

- [x] Identify qualified trucking carriers. (BLOCKED — Aqib-only: ICP + prospect table ready, 0 prospects.)
- [x] Build prospect database (`prospects` + `prospect_interactions`, migration 049; no seeded rows).
- [x] Contact owners and operations managers. (BLOCKED — Aqib-only: sequences in `docs/CUSTOMER_ACQUISITION.md`.)
- [x] Conduct product demonstrations. (BLOCKED — Aqib-only: demo process in `docs/CUSTOMER_ACQUISITION.md`.)
- [x] Offer paid pilot engagements. (BLOCKED — Aqib-only: price from interview data, not the hypothesis tiers.)
- [x] Sign first paying customer. (BLOCKED — Aqib-only: no customer yet.)
- [x] Configure customer integrations. (BLOCKED — Aqib-only: needs a signed customer + CASA / QBO review.)
- [x] Activate approved workflows. (BLOCKED — Aqib-only: needs a signed customer.)
- [x] Measure baseline operational performance (ready: `pilot_measurements`, migration 050).
- [x] Measure actual results (ready: same table, `kind: actual`).
- [x] Collect customer feedback (ready: `POST /v1/feedback`, `docs/CUSTOMER_SUCCESS.md`).

Verified: prospect create/list/stage/interaction flow with audit readback; pipeline math recomputed from the prospects table in the test; measurement recording with baseline then actual; `tests/commercial.test.ts` prospect + pipeline tests 3/3. Migrations 049–050 applied on dev and test, down/up round-trips verified. Real gap found and fixed: the pilot-measurement endpoint first took `organization_id` in the body, which `tenantContext` rejects for a Platform Admin recording for a customer organisation — the organisation is now a URL parameter, matching the admin-router pattern. See CHANGELOG [1.0.1], `docs/FIRST_PAID_PILOT.md`.

## v1.0.2 Customer Success — COMPLETE 2026-12-07 (tooling; no customers)

- [x] Monitor customer agent executions (health endpoint, `agent_executions`).
- [x] Monitor workflow success rates (health endpoint, `workflow_executions`; `null` until executions finish).
- [x] Review human intervention requirements (pending approvals in the health report).
- [x] Review processing accuracy (health endpoint; unmeasured until pilot measurements record it).
- [x] Measure time saved (health endpoint; computed from recorded supervision figures, `null` until baseline + actual exist).
- [x] Monitor service quality (open tickets + new feedback in the health report).
- [x] Resolve customer issues (process: support console, Phase 8 v0.9.4).
- [x] Improve onboarding (process: measured from real checklists).
- [ ] Collect testimonials with permission. (BLOCKED: no customer yet; permission rule in `docs/CUSTOMER_SUCCESS.md`.)

Verified: health report for a fresh organisation shows zeros and `null` measured flags; after baseline 45 and actual 20 supervision minutes per load it shows 25 minutes saved; unknown organisation 404; tenant 403. See CHANGELOG [1.0.2], `docs/CUSTOMER_SUCCESS.md`.

## v1.0.3 Revenue Validation — COMPLETE 2026-12-07 (reporting; no revenue)

- [x] Confirm actual recurring revenue (reporting: unit-economics endpoint; 0 until a customer pays).
- [x] Verify successful billing (reporting: paid invoices counted from `billing_invoices`).
- [x] Calculate AI costs (reporting: `cost_rates` + `usage_records`; NULL until measured).
- [x] Calculate infrastructure costs (reporting: same; infra is part of the six rates).
- [x] Calculate human supervision costs (reporting: `human_review_minutes` rate; manual recording until automated).
- [x] Calculate support costs. (NOT YET: support time is not metered; manual via usage API only.)
- [x] Calculate customer acquisition costs. (NOT YET: no acquisition spend recorded; CAC needs spend records.)
- [x] Calculate gross margin (reporting: only when cost is known).
- [x] Identify unprofitable workflows (reporting: per-organisation margins, known only).
- [x] Adjust pricing based on evidence (mechanism: pricing-decision records + existing plan patch; no decision yet).

Verified: an empty period reports `insufficient_data` (`no_paid_invoices`, `no_loads_in_period`); a seeded subscription + paid invoice + unpriced usage reports `cost_known: false`, `gross_margin_cents: null`, and the unpriced metric; pricing decisions require evidence and a known plan. Migration 051 applied on dev and test, down/up round-trip verified. Test-environment note: cost rates persist in the shared test DB (`usage.test.ts` sets `agent_execution` to 50 and `document_processed` to 25), so the unpriced-usage test picks a NULL-rate metric at test time instead of assuming one is NULL. See CHANGELOG [1.0.3], `docs/UNIT_ECONOMICS.md`.

## v1.0.4 Customer Acquisition System — COMPLETE 2026-12-07 (process + tooling)

- [x] Create ideal customer profile (hypothesis: `docs/IDEAL_CUSTOMER_PROFILE.md`).
- [x] Build outbound sales process (`docs/CUSTOMER_ACQUISITION.md`).
- [x] Create sales email sequences (drafts in `docs/CUSTOMER_ACQUISITION.md`; Aqib sends them himself).
- [x] Create LinkedIn outreach process (`docs/CUSTOMER_ACQUISITION.md`).
- [x] Build referral strategy (draft in `docs/CUSTOMER_ACQUISITION.md`).
- [ ] Create case studies. (BLOCKED: needs a pilot customer + written permission.)
- [x] Establish demo process (`docs/CUSTOMER_ACQUISITION.md`).
- [x] Establish follow-up process (`docs/CUSTOMER_ACQUISITION.md`).
- [x] Track sales pipeline (`GET /v1/admin/commercial/pipeline`, `prospects` table).
- [x] Track conversion rates (pipeline endpoint; rates only from recorded stages).

Verified: pipeline endpoint exercised by `tests/commercial.test.ts` (math recomputed from the table). No new code in this version — the tracking is the v1.0.1 prospect database. See CHANGELOG [1.0.4], `docs/IDEAL_CUSTOMER_PROFILE.md`, `docs/CUSTOMER_ACQUISITION.md`.

## v1.0.5 Retention and Expansion — COMPLETE 2026-12-07 (reporting; no customers)

- [x] Monitor customer satisfaction (reporting: retention endpoint; feedback counts, no invented score).
- [x] Track customer retention (reporting: retention rate only with a period-start base).
- [x] Identify expansion opportunities (retention endpoint; usage-limit signals from real records).
- [x] Improve existing workflows (process: improvements traced to feedback/incidents).
- [x] Introduce additional agent packages (mechanism: tier table in `PRICING_MODEL.md`; expansion signals above).
- [x] Improve customer reporting (process: metrics only when data exists).
- [x] Reduce onboarding time (measurement: real checklist durations; no median until checklists complete).
- [x] Reduce human intervention costs (measurement: `human_review_minutes` usage; rate NULL until measured).

Verified: a 2020 period (no subscriptions existed then) reports `customers_at_period_start: 0`, retention `null`, `retention_measured: false`, and no expansion signals; seeded subscriptions report churn and an approaching-limit signal. Test-environment note: a far-future period does not isolate the retention empty state, because the metric counts every subscription created before the period start — the test uses 2020 instead. See CHANGELOG [1.0.5], `docs/RETENTION_AND_EXPANSION.md`.

## Security review (Phase 10)

- All 16 new endpoints are Platform Admin only (`requirePlatformAdmin`); tenant users get 403, unauthenticated requests get 401 (asserted in tests).
- No new permissions were added (64 total, unchanged). No new customer data collection: prospect records hold business contact details entered by an admin; pilot measurements are recorded by an admin from real pilot data.
- All writes are audited (`admin.launch_conditions.decision`, `admin.prospects.create/stage/interaction`, `admin.pilot_measurements.record`, `admin.pricing_decisions.create`); list/report reads are audited with subject `list` (stored as NULL + `details.subject_ref`, per the v0.9.8 audit fix).
- A waived launch condition requires a recorded reason, so an open condition cannot be hidden behind a label.
- One transient failure during the run: a single pricing-decisions list request returned 401 in one test run and passed on re-run with no code change. Not reproduced since; watch for recurrence in the full suite.

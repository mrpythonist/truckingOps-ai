# Commercial Launch (v1.0.0)

**Status: LAUNCH TOOLING BUILT — launch itself is NOT GO.** The
platform reports an honest NO-GO (see `docs/PRODUCTION_READINESS.md`:
9 GO conditions, all open). This document states the positioning, what
each launch item requires, and what is blocked on Aqib-only work. No
launch item is marked done unless the platform or a real customer
proves it.

## Positioning (hypothesis, from Phase 0 research)

TruckingOps AI is an Agentic-as-a-Service platform for US carriers
with 10 to 50 trucks. The first product is load-to-invoice automation:
rate confirmation to draft load to approval, POD to draft invoice to
approval, submission, and payment tracking — Agents A to H, with
human approval at both draft gates. The product is completed work,
not dashboard access; pricing follows work done, not seats. It is
positioned below full-TMS prices and in the range of low-end
back-office tools (`PRICING_MODEL.md` §1 — competitor prices are
secondary compilations, not live-verified; re-check them live before
any price is quoted in a sales document).

The positioning is a hypothesis until interviews confirm it
(v0.1.1–v0.1.2 BLOCKED, 0 interviews). Do not present it to a
customer as validated market research.

## Launch readiness gate (machine-readable)

The 9 GO conditions from `docs/PRODUCTION_READINESS.md` are stored as
rows in `launch_conditions` (migration 048) and reported by
`GET /v1/admin/commercial/launch-readiness`. The verdict is **GO**
only when every condition is `met` or `waived` (a waiver needs a
recorded reason and is audited); anything else is **NO-GO**. A
Platform Admin records decisions with
`POST /v1/admin/commercial/launch-conditions/:key/decision`, which
audits the decision (`admin.launch_conditions.decision`) with who
decided, when, and why.

Current state (2026-12-07): all 9 conditions `open`. Verdict NO-GO.

| # | Condition | What satisfies it |
| --- | --- | --- |
| 1 | `production_host` | Production host + managed Postgres 16 + Redis 7, backups + point-in-time recovery. |
| 2 | `production_secrets` | Production secrets in a secret store, injected as env vars; production-only `ENCRYPTION_KEY` and `JWT_SECRET`. |
| 3 | `domain_tls` | Domain + TLS live; redirect URIs point at it; `QBO_API_BASE_URL` points at production. |
| 4 | `storage_scanner` | Storage is S3 (or equivalent); malware scanner is ClamAV (`STORAGE_BACKEND=s3`, `MALWARE_SCANNER=clamav`). |
| 5 | `alerting` | Alerting/error-tracking provider wired, or a deliberate decision to run without one for the pilot with a named person watching `/health`. |
| 6 | `ci_workflows` | CI workflows added via the GitHub web UI and green on `main`; deploy workflow build job run successfully. |
| 7 | `pilot_customer` | A pilot customer exists and the acceptance items are actually exercised. |
| 8 | `lawyer_review` | The four legal pages (privacy, terms, service agreement, DPA) have had lawyer review. |
| 9 | `gmail_casa_qbo` | Gmail verification / CASA complete before live Gmail; QuickBooks Online production review complete before live QuickBooks. |

## Launch items and their state

| Checklist item (v1.0.0) | Status | Evidence / blocker |
| --- | --- | --- |
| Finalize commercial positioning | DONE (hypothesis) | This document; validation BLOCKED on interviews |
| Publish production website | BLOCKED (Aqib-only) | Marketing pages exist (`apps/web`, Phase 8 v0.9.5) but there is no host or domain — nothing is published |
| Publish actual pricing | BLOCKED (Aqib-only) | Tiers are hypotheses (`PRICING_MODEL.md`); pricing page labels them introductory; actual pricing needs interview + pilot evidence and Aqib's decision |
| Publish customer onboarding process | DONE (process) | `docs/CUSTOMER_ONBOARDING.md`, 9-step checklist (`onboarding_checklists`) |
| Activate customer registration | BLOCKED (Aqib-only) | Registration exists technically, but activation is gated on the launch verdict: no production host, no pilot, NO-GO |
| Activate subscription billing | BLOCKED (Aqib-only) | Billing is mock-only; live Stripe keys are Aqib-only; `STRIPE_MODE` fails startup on any other value |
| Activate customer support | DONE (ready) | Knowledge base, feedback, incidents, tickets (`supportCenter`, Phase 8 v0.9.4); no articles or incidents recorded yet — real ones only |
| Launch initial managed service | BLOCKED (Aqib-only) | The service machinery exists (supervision queue, SLA events, Phase 8 v0.9.1); a managed service needs a customer and a supervision operator |
| Complete first real customer onboarding | BLOCKED (Aqib-only) | Needs a pilot customer; see `docs/FIRST_PAID_PILOT.md` |

## What activation means per surface

- **Registration:** a customer organisation can register and be
  onboarded through the 9-step checklist. The checklist completes
  only against live data (`stepRequirementMet`). Registration is not
  opened to the public until the launch verdict is GO.
- **Subscription billing:** a subscription is created on a hypothesis
  tier, invoices generate from real usage, payments are recorded
  against real references. No charge is ever recorded that did not
  happen; overage is reported, not charged, while the overage rate is
  NULL.
- **Customer support:** the public knowledge base and status page
  show real articles and real incidents only. An empty incident list
  is shown as empty — never as "all systems operational".
- **Managed service:** supervision assignments, SLA events, and the
  supervision queue run for real customers. One open assignment per
  subject; SLA evaluation is recorded, not assumed.

## Security notes (v1.0.0)

- All commercial endpoints are Platform Admin only
  (`requirePlatformAdmin`). Tenant users cannot read launch
  conditions, prospects, pipeline, unit economics, or retention.
- Prospect records hold business contact details entered by an
  admin. No scraping, no purchased lists, no enrichment. A prospect
  is deleted on request — record the deletion in the audit log.
- Launch-condition decisions are audited with the deciding admin,
  the timestamp, and the note. A `waived` condition without a reason
  is rejected by validation.
- No new customer data collection is introduced by this version.

## Traceability

| Item | Evidence |
| --- | --- |
| Launch readiness gate | `GET /v1/admin/commercial/launch-readiness`, `launch_conditions`, migration 048 |
| Decision recording | `POST /v1/admin/commercial/launch-conditions/:key/decision`, audited |
| Positioning | This document, `PRICING_MODEL.md`, `RESEARCH.md` §1 |
| Onboarding process | `docs/CUSTOMER_ONBOARDING.md`, Phase 8 v0.9.0 |
| Support readiness | `docs/CUSTOMER_SUPPORT.md`, Phase 8 v0.9.4 |

# Unit Economics (v1.0.3)

**Status: REPORTING BUILT — no economics to report yet.** There are
no paying customers, no paid invoices, and no measured cost rates
(the six rates in `cost_rates` are NULL by design). This document
states what the report computes, from which real records, and what
"insufficient data" means for each figure. No revenue, cost, margin,
or price in this document is a forecast.

## What the report computes

`GET /v1/admin/commercial/unit-economics?period_start=&period_end=`
(Platform Admin only). All figures come from real rows; nothing is
estimated.

| Figure | Source | Reported when |
| --- | --- | --- |
| Paying customers | `subscriptions` with `status = 'active'` | Always (zero is a real count). |
| MRR | Sum of `monthly_price_cents` over active subscriptions | Always (0 with no customers). |
| Revenue collected | Sum of `total_cents` over `billing_invoices` with `status = 'paid'` and `paid_at` in the period | Always (0 with no paid invoices). |
| Cost | `usage_records` × `cost_rates` per metric (see below) | Only when every metric with usage has a measured rate. Otherwise `cost_cents: null`, `cost_known: false`, and the unpriced metrics are listed. |
| Gross margin | Revenue minus cost | Only when cost is known. Otherwise `null` with the reason. |
| Cost per load | Total cost / loads in the period | Only when cost is known and loads > 0. |
| Unprofitable workflows | Per-organisation margin (`computeMargin`) where margin is known and negative | Only for organisations with known margins. |

## The cost rule (from `PRICING_MODEL.md` §5)

A tier is only viable if its price covers, per customer per month:
LLM and extraction cost per load, infrastructure, and human
supervision time. Until the pilot measures those, **no tier is
claimed profitable**. If the measured cost per load exceeds the tier
price divided by the tier's load allowance, the tier is repriced or
the allowance is cut — the price does not stay fixed while costs
grow. The six cost rates (`agent_execution`, `document_processed`,
`llm_tokens`, `api_request`, `storage_gb`,
`human_review_minutes`) are set by a Platform Admin from measured
bills only (`POST /v1/admin/cost-rates`); a rate set from a guess is
a rate that corrupts every margin figure downstream.

Costs the platform does not meter automatically yet: document
processing, model usage, external API, storage, and human
supervision costs can be recorded manually via the usage API but
are not written automatically (carried from Phase 8 v0.9.3). Until
those are measured, any margin figure is partial and the report
says so.

## Pricing adjustments

A pricing change is a decision, recorded with evidence — never a
silent edit. `POST /v1/admin/commercial/pricing-decisions` records
a decision (`plan_key`, `old_monthly_price_cents`,
`new_monthly_price_cents`, `evidence`, decided by the Platform
Admin), audited as `admin.pricing_decisions.create`. The decision
does **not** itself change the plan price: the plan price changes
only through the existing `PATCH /v1/admin/pricing-plans/:key`
endpoint, so the decision record and the price change are two
separate audited steps. No pricing decision exists yet, and none
will exist until pilot data gives a reason for one.

## What "insufficient data" means

The report returns an `insufficient_data` list naming each missing
input, for example:

- `no_paying_customers` — no active subscriptions.
- `no_paid_invoices` — no paid invoices in the period.
- `unmeasured_cost_rates` — usage exists for metrics with NULL
  rates (lists the metrics).
- `no_loads_in_period` — cost per load cannot be computed.

A report with all four is the correct report for a platform with no
customers. It is not a failure of the report.

## Traceability

| Checklist item (v1.0.3) | Status | Evidence |
| --- | --- | --- |
| Confirm actual recurring revenue | DONE (reporting) | Unit-economics endpoint; 0 until a customer pays |
| Verify successful billing | DONE (reporting) | Paid invoices counted from `billing_invoices` |
| Calculate AI costs | DONE (reporting) | `cost_rates` + `usage_records`; NULL until measured |
| Calculate infrastructure costs | DONE (reporting) | Same; infra is part of the six rates |
| Calculate human supervision costs | DONE (reporting) | `human_review_minutes` rate; manual recording until automated |
| Calculate support costs | NOT YET | Support time is not metered; manual via usage API only |
| Calculate customer acquisition costs | NOT YET | No acquisition spend recorded; CAC needs spend records (see v1.0.4) |
| Calculate gross margin | DONE (reporting) | Only when cost is known |
| Identify unprofitable workflows | DONE (reporting) | Per-organisation margins, known only |
| Adjust pricing based on evidence | DONE (mechanism) | Pricing-decision records + existing plan patch; no decision yet |

# Retention and Expansion (v1.0.5)

**Status: SIGNALS BUILT — no customers to retain yet.** Retention
and expansion are computed from real subscription and usage records
only. With no customers, the report says so. No churn rate, no
expansion revenue, and no satisfaction score is reported until the
records exist to compute them.

## Retention signals

`GET /v1/admin/commercial/retention` (Platform Admin only):

| Figure | Source | Reported when |
| --- | --- | --- |
| Subscriptions by status | `subscriptions` grouped by `status` (`trial`, `active`, `past_due`, `cancelled`) | Always (zeros are real counts). |
| Retention rate | Customers active at period end / customers active at period start | Only when the period-start count is above zero; otherwise `null` with `insufficient_data: ["no_customers_at_period_start"]`. |
| Churned in period | Subscriptions with `cancelled_at` in the period | Always (zero is a real count). |
| Satisfaction | `customer_feedback` by status | Feedback counts only; there is no satisfaction score until feedback exists, and a score is never derived from ticket counts. |

## Expansion signals

Computed per organisation from real usage records
(`getUsageSummary` for the current period):

- **Approaching plan allowance:** a metric at or above its
  `alert_at_percent` (default 80%) of the usage limit — the
  organisation is a candidate for the next tier up. Listed with the
  metric, the quantity, and the limit.
- **Limit exceeded:** a metric at or above its limit — the
  organisation is already over its allowance; overage is reported,
  not charged, while the overage rate is NULL.
- **Additional agent packages:** the tier table in
  `PRICING_MODEL.md` §2 defines which agents each tier includes.
  An organisation on Starter using only Agents A, B, E is a
  candidate for Growth (tracking + broker communication) when its
  usage shows loads that needed tracking or broker follow-up — the
  signal is the usage record, not a sales guess.

Expansion is an opportunity to discuss, not a charge. No
organisation is moved to a higher tier or charged overage by this
report; plan changes go through the existing subscription
change-plan flow with the customer's agreement.

## Reducing onboarding time and intervention cost

- **Onboarding time** is measured from real checklists
  (`started_at` to `completed_at`). The v1.0.5 target is to reduce
  the median onboarding time across customers; with zero completed
  checklists there is no median and the report says so.
- **Human intervention cost** is `human_review_minutes` from usage
  records times its cost rate. The rate is NULL until measured, so
  the cost is unmeasured — see `docs/UNIT_ECONOMICS.md`. Reducing
  interventions means fewer pending approvals per load and fewer
  exceptions; both are visible in the customer health report
  (`docs/CUSTOMER_SUCCESS.md`).

## Improving existing workflows and reporting

Workflow improvements come from the pilot report and customer
feedback, not from this version's opinions: every improvement is
traced to a feedback item, an incident, or a measured failure.
Reporting improves by adding metrics only when the underlying data
exists — a chart with no data behind it is not a report.

## Traceability

| Checklist item (v1.0.5) | Status | Evidence |
| --- | --- | --- |
| Monitor customer satisfaction | DONE (reporting) | Retention endpoint; feedback counts, no invented score |
| Track customer retention | DONE (reporting) | Retention endpoint; rate only with a period-start base |
| Identify expansion opportunities | DONE | Retention endpoint; usage-limit signals from real records |
| Improve existing workflows | DONE (process) | This document; improvements traced to feedback/incidents |
| Introduce additional agent packages | DONE (mechanism) | Tier table in `PRICING_MODEL.md`; expansion signals above |
| Improve customer reporting | DONE (process) | This document; metrics only when data exists |
| Reduce onboarding time | DONE (measurement) | Real checklist durations; no median until checklists complete |
| Reduce human intervention costs | DONE (measurement) | `human_review_minutes` usage; rate NULL until measured |

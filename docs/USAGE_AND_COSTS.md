# Usage and Cost Management (v0.9.3)

How TruckingOps AI meters usage, prices it, and reports gross margin — without
ever inventing a cost.

## The honest-cost rule

A cost rate is a *measured* number. Until a pilot produces real bills
(LLM spend, document-processing spend, infrastructure spend), every metric's
`unit_cost_cents` is **NULL** — unpriced. The API never substitutes a guess:

- A usage summary with usage on an unpriced metric reports
  `cost_known: false`, `total_cost_cents: null`, and names the unpriced
  metrics. The quantity is still shown — the usage is real, only the price
  is unknown.
- A gross-margin report with any unpriced usage reports
  `margin_known: false` and `margin_cents: null`, while still reporting the
  revenue (paid invoices are real money).
- Only a Platform Admin sets a rate (`POST /v1/admin/cost-rates`), and only
  from a measured pilot cost. A rate may be cleared back to NULL at any time.

## Metered metrics

| Metric | What one unit is |
| --- | --- |
| `agent_execution` | One agent execution (recorded automatically by the load-intake pipeline, one row per execution, deduped) |
| `document_processed` | One document run through extraction/classification |
| `llm_tokens` | One LLM token (counted when an agent call reports token usage) |
| `api_request` | One API request |
| `storage_gb` | One gigabyte-month of stored documents |
| `human_review_minutes` | One minute of human review time |

Metering writes to `usage_records` (migration 009). The load-intake pipeline
records one `agent_execution` row per execution via `recordUsageForExecution`;
the call is best-effort (a metering failure is logged and never breaks intake)
and deduped on `agent_execution_id`, so a re-run never double-counts.

## Usage limits (reporting thresholds, not blocks)

A Platform Admin sets a monthly limit per metric
(`POST /v1/admin/organizations/:organizationId/usage-limits`, default alert
threshold 80%). A limit is a reporting threshold: the summary flags
`approaching_limit` at the threshold percentage and `limit_exceeded` at or
above the limit. **No agent is stopped mid-flight by a limit row** — stopping
a load mid-intake would strand a customer. If limits ever become enforcement,
that is a separate, customer-visible decision.

## Cost alerts

A customer (or admin) creates an alert (`POST /v1/usage/cost-alerts`) with a
threshold in cents for one metric. Each recorded usage re-evaluates the alert
against the current month's priced cost:

- `active` → `triggered` when the month's cost reaches the threshold.
- `triggered` → `acknowledged` when a user acknowledges it (acknowledging
  does not silence a fresh crossing: the alert re-arms to `active` once the
  cost falls back below the threshold).
- An alert with no measured rate for its metric never fires — there is no
  cost to compare against, and the alert stays `active`.

## Gross margin (Platform Admin only)

`GET /v1/usage/margin?period_start=&period_end=&organization_id=` computes,
for one customer and one period:

- **Revenue**: the sum of the customer's *paid* billing invoices in the
  period (unpaid invoices are not revenue).
- **Cost**: usage in the period times the measured rates.
- **Margin**: revenue minus cost, with a percentage when revenue is positive.
- `margin_known` is false whenever any used metric is unpriced.

A tenant user gets 403 on this endpoint. A customer sees usage, costs, limits
and alerts — never the platform's margin on their account.

## API

| Endpoint | Who | Purpose |
| --- | --- | --- |
| `POST /v1/usage/records` | Owner, Office/AR Clerk (`usage:manage`) | Record metered usage |
| `GET /v1/usage/summary` | `usage:view` | Monthly usage and cost summary |
| `GET /v1/usage/margin` | Platform Admin only | Gross margin for one customer |
| `GET /v1/usage/limits` | `usage:view` | Monthly limits |
| `GET /v1/usage/cost-alerts` | `usage:view` | Cost alerts (optional `?status=`) |
| `POST /v1/usage/cost-alerts` | `usage:manage` | Create a cost alert |
| `POST /v1/usage/cost-alerts/:id/acknowledge` | `usage:manage` | Acknowledge a triggered alert |
| `GET /v1/admin/cost-rates` | Platform Admin | All measured rates |
| `POST /v1/admin/cost-rates` | Platform Admin | Set (or clear) a rate |
| `POST /v1/admin/organizations/:id/usage-limits` | Platform Admin | Set a monthly limit |

## Web

`/usage` (PortalNav "Usage"): current-month summary, per-metric cost and
limit flags, cost alerts with acknowledge and create.

## What is NOT here yet (blocked, not faked)

- No measured rates exist. All six seeded rates are NULL. Real rates require
  a pilot and real provider bills — a Platform Admin enters them when they
  exist.
- No live LLM token counts are wired yet: agents report `tokens_in` /
  `tokens_out` on executions, but no `llm_tokens` usage row is written from
  them yet. The load-intake pipeline writes `agent_execution` rows only.
- No dunning or suspension automation: a limit or an alert never suspends a
  customer. Suspension stays a manual Platform Admin action (see v0.9.2).
- No cost forecasting. The summary reports the current month only.

## Tests

`apps/api/tests/usage.test.ts` — 10 tests: unpriced reporting, priced costing,
validation, limit approaching/exceeded, alert trigger and acknowledge, margin
403 for tenants, margin from paid invoices minus measured costs, margin unknown
while unpriced, one deduped usage row per agent execution, tenant/role
isolation.

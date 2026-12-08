# Advanced Business Intelligence (v1.5.0)

Customer KPIs, trends, revenue forecasts, cost analysis, exception
trends, and management recommendations. Every figure is computed
from the tenant's own rows at request time (or frozen into a
snapshot). Nothing is estimated, projected beyond its label, or
invented.

## Definitions (a report is only as honest as its definitions)

- **Delayed load:** delivery_date in the past, status not delivered /
  invoiced / paid / cancelled (the operations-intelligence
  definition, reused unchanged).
- **Missing POD:** a load in delivered / invoiced / paid with no `pod`
  document row. `missing_pod_rate` is `null` until a delivered load
  exists.
- **Revenue:** customer invoices that transitioned to `paid` in the
  period (recorded in `invoice_history`). A paid invoice with no
  recorded transition is not counted — the report states its basis
  instead of guessing.
- **Approval turnaround:** mean hours from approval creation to
  decision, over decisions in the period; `null` until a decision
  exists.
- **Cost:** usage records times measured rates (`getUsageSummary` /
  `computeMargin`, reused). Cost is `null` and `cost_known: false`
  while any used metric has a NULL rate. Cost per load divides by
  delivered loads and is `null` when there are none.

## Endpoints (`intelligence:view`, snapshots need `intelligence:generate`)

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/v1/bi/kpi?period_start&end` | Loads, invoices, revenue, approvals, exceptions, documents |
| GET | `/v1/bi/trends?weeks=` | Weekly loads created, invoices issued, revenue |
| GET | `/v1/bi/revenue-forecast` | 4-week projection (see below) |
| GET | `/v1/bi/cost-analysis?period_start&end` | Revenue, cost, margin, cost per load, cost by metric |
| GET | `/v1/bi/exception-trends?weeks=` | Weekly exceptions by type + open by severity |
| GET | `/v1/bi/recommendations?period_start&end` | Rule-based recommendations |
| POST | `/v1/bi/snapshots` | Freeze one kind + period |
| GET | `/v1/bi/snapshots?kind=` | List snapshots |
| GET | `/v1/bi/snapshots/:id` | One snapshot |

## Revenue forecast

A least-squares line fitted to weekly paid revenue over the last 8
weeks, projected 4 weeks forward. It is labelled a projection with
its basis and confidence; it is never a guarantee, and confidence is
never `high` (`medium` only with 8 weeks of revenue and R² ≥ 0.5,
otherwise `low`). Fewer than 3 weeks with paid revenue means no
forecast is computed — the response says so in `insufficient_data`
instead of projecting from nothing.

## Management recommendations

Rules over the measured figures, each carrying its basis and
`derived: true`:

- `chase_missing_pods` — missing-POD rate above 10%.
- `review_delayed_loads` — delayed loads in the period.
- `clear_approval_queue` — pending approvals with average
  turnaround above 24 hours.
- `review_high_severity_exceptions` — open high-severity exceptions.
- `no_activity` — no loads in the period (nothing to optimize).
- `no_action_needed` — nothing crosses a threshold. This is not a
  clean bill of health, only that the measured figures raise no flag.

A recommendation suggests; a human decides. No recommendation ever
moves money, changes a price, or dispatches anything.

## Snapshots

`bi_snapshots` freezes one computation for one kind and period, the
same pattern as the operations-intelligence reports. A snapshot is
evidence of what was computed and when — regenerating the same kind
and period later may differ if the underlying rows changed.

## Security notes

- All endpoints are tenant-scoped; a tenant sees only its own
  figures. Snapshot creation is audited.
- pg returns DATE columns as JS Date objects; week-start values are
  normalized to `YYYY-MM-DD` strings before use (as Map keys, two
  Date objects for the same day are not equal).

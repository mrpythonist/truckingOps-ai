# Operations Intelligence Agent (v0.8.2)

The Operations Intelligence Agent computes daily operational summaries,
revenue analytics, truck utilization, delayed loads, missing PODs,
outstanding invoices, and exception summaries. **Every number is a
deterministic SQL computation over the tenant's own database rows —
nothing is model-generated, estimated, or invented.** A section with no
rows reports zeros and empty lists, never an estimate. A stored report
is a frozen snapshot of that computation for one kind and period.

## Definitions

A report is only as honest as its definitions; these are the ones the
service implements, in `services/intelligenceService.ts`:

- **Delayed load**: a load whose `delivery_date` is in the past and
  whose status is not `delivered` / `invoiced` / `paid` / `cancelled`.
  A load with no delivery date is never delayed — there is no date to
  be late by. `days_late` is whole days past the delivery date.
- **Missing POD**: a load in `delivered` / `invoiced` / `paid` with no
  `pod` document row for it. Loads not yet delivered are excluded —
  the POD cannot exist before delivery.
- **Truck utilization**: trucks with at least one load assigned
  (`truck_id`) whose pickup or delivery overlaps the period, divided
  by the total trucks in the tenant. "Busy" means assigned to a load
  in the period; it says nothing about miles or hours.
- **Revenue**: delivered loads in the period (sum of
  `total_rate_cents`), invoices issued in the period (sum of
  `total_cents`, void invoices excluded), payments received in the
  period (sum of `amount_cents`, status `received` only).
- **Outstanding invoices**: the v0.8.0 AR aging computation, reused
  unchanged (`computeAging` from the payment follow-up service) —
  same buckets, same totals.
- **Exceptions summary**: open exceptions only, counted by type and
  severity; resolved/dismissed exceptions are excluded from the
  counts (they are history, not the current picture).

## Data

Migration 038 (`db/migrations/038_operations_intelligence.sql`):

- `operations_reports` — one row per organisation, kind, and period
  (unique constraint); `payload` JSONB holds the frozen computation;
  `generated_by` records who generated it. Regenerating the same
  kind + period replaces the previous snapshot (upsert), so the table
  never holds two snapshots for the same period.
- Report kinds: `daily_summary`, `revenue`, `utilization`,
  `delayed_loads`, `missing_pod`, `outstanding_invoices`,
  `exceptions_summary`.
- Permissions: `intelligence:view` (Owner, Dispatcher, Office/AR
  Clerk, Safety) and `intelligence:generate` (Owner + Office/AR
  Clerk).

## Endpoints

All under `/v1/intelligence`, all tenant-scoped; reads require
`intelligence:view`, generation requires `intelligence:generate`.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/daily-summary` | Full summary for a day (`?date=`) or range (`?start=&end=`) |
| GET | `/revenue` | Delivered-load, issued-invoice, and received-payment totals |
| GET | `/utilization` | Truck utilization for the period |
| GET | `/delayed-loads` | Loads past delivery date, not yet delivered |
| GET | `/missing-pod` | Delivered loads with no POD document |
| GET | `/outstanding-invoices` | AR aging report (v0.8.0 computation) |
| GET | `/exceptions-summary` | Open exceptions by type and severity |
| POST | `/reports` | Generate + store a snapshot (`kind`, `period_start`, `period_end`) |
| GET | `/reports` | Stored snapshots, filter by `kind` |
| GET | `/reports/:id` | One stored snapshot |

## Agent K — `apps/agents/ops_intelligence/`

Pure functions in `report.py` (`is_delayed`, `days_late`, `has_pod`,
`missing_pod`, `utilization_percent`, `summarize_loads`,
`summarize_revenue`, `summarize_exceptions`) mirror the API rules;
`graph.py` runs gather → compute → review and ends `ready` (computed,
nothing needs attention), `attention` (delayed loads, missing PODs, or
open exceptions exist), or `blocked` (no loads, invoices, or trucks at
all — nothing to report on). Registered in `apps/agents/main.py`
(`POST /agents/ops-intelligence/run`); the API catalog already listed
`operations_intelligence` from the Phase 0 spec.

## Web

`/intelligence` (nav: Intelligence): daily summary for a chosen date
(loads, revenue, utilization, delayed loads, missing PODs,
outstanding invoices, open exceptions), a generate form for storing a
report snapshot, and the stored-reports list. The page states plainly
that every number is computed from the database.

## Verified

- `apps/api/tests/intelligence.test.ts` (11) — all pass: daily summary
  from real rows (loads, revenue, utilization 50%, delayed 1 day,
  missing PODs, aging bucket 31-45, exceptions); revenue totals;
  utilization 0% with no trucks and 100% when all busy; delayed-load
  exclusions (delivered, no date, future date); missing-POD exclusions
  (undelivered, POD present); aging reuse (61+ bucket); exceptions
  summary (open only, by type/severity); generate + regenerate
  replaces; kind/period validation; Dispatcher view-only / Office
  generate; cross-tenant isolation.
- `apps/agents/tests/test_ops_intelligence.py` (10) — all pass; full
  agent suite 134/134. `tests/migrations.test.ts` updated (38
  migrations, 53 permissions). Migration 038 applied on dev; down/up
  round-trip verified on `truckingops_test`. API + web + shared
  `tsc --noEmit`: clean.

## Bugs found by the tests

- **Route paths missing the `/intelligence` prefix**: the router is
  root-mounted (like the compliance router), so `/daily-summary`
  registered as `/v1/daily-summary` and every intelligence endpoint
  404'd. All paths now carry the prefix.
- **Wrong import in the route**: `computeAging` was imported from the
  intelligence service, which only uses it internally and does not
  export it — the outstanding-invoices endpoint 500'd. It is now
  imported from the payment follow-up service.
- **Missing-POD date boundary (real service bug)**: the query compared
  a `TIMESTAMPTZ` delivery date against a `DATE` (midnight), so a
  load delivered later the same day was wrongly excluded. The
  comparison is now against the end of the period day.
- **Test helper bugs (2, both in the tests)**: the test imported
  `app` from `../src/app` (the module exports `createApp`; `app`
  lives in the test helpers) and called `pool.end()` after
  `closeTestResources()` had already ended the pool.

## Known limitations

- Reports are computed on demand or stored as snapshots; there is no
  scheduled daily generation and no email delivery of the summary.
- Utilization is assignment-based only (a truck with a load in the
  period counts as busy); it does not measure miles, hours, or
  dwell time.
- No external benchmark: revenue and utilization have no industry
  comparison — the numbers are the tenant's own, nothing else.
- The down migration for 038 removes both intelligence permissions
  and the reports table; stored snapshots are lost with it.

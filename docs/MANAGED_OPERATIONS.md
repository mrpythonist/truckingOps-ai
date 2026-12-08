# Scalable Managed Operations (v1.6.0)

Supervision queues and workload routing, automated customer-health
monitoring, AI cost budgets, standardized onboarding targets, and
the service-delivery margin view. This is the tooling for running
many customers the same way — the same queues, the same checks, the
same onboarding clock — instead of ad-hoc work per customer.

## Permissions

Reads use `service:view` (Owner, Office/AR Clerk). Writes use
`organization:manage` (Owner-only in practice). All writes are
audited.

## Supervision queues and workload routing

- `POST /v1/managed-operations/queues` — create a queue: a name,
  an optional description, the exception types it handles, and the
  user it is assigned to. Names are unique per organization.
- `GET /v1/managed-operations/queues[/:id]`, `PATCH`, `DELETE`.
- `POST /v1/managed-operations/routes` — send one exception type to
  one queue (one route per type per organization).
- `POST /v1/managed-operations/exceptions/:id/route` — route a real
  exception to its queue and assign the queue's user to it. 404 when
  no route exists for that exception type; the exception is not
  silently dropped anywhere.

A queue is where one kind of operational work goes. Routing does not
resolve the exception — a human still does that.

## Automated customer-health monitoring

Five checks, each run against the real tables, each recording
pass / warn / fail with the measured value:

| Check | What it measures | Default thresholds |
| --- | --- | --- |
| `pending_approvals_age` | Pending approvals, oldest age in hours | max 5 pending, max 24 h old |
| `failed_jobs` | Dead-letter jobs pending in the last 24 h (this tenant only) | max 5 |
| `unmeasured_costs` | Whether this month's usage has measured rates | fails when any used metric is unpriced |
| `open_exceptions` | Open exceptions, high-severity open | max 0 high, max 10 open |
| `stale_loads` | Loads past delivery date, not delivered / invoiced / paid / cancelled | max 3 |

- `POST /v1/managed-operations/health-monitors` — configure a
  check's thresholds (defaults are merged in, not replaced wholesale).
- `POST /v1/managed-operations/health-monitors/:checkKey/run` and
  `POST /v1/managed-operations/health-monitors/run-all`.
- `GET /v1/managed-operations/health-monitors[/:checkKey]`.

A check that has never run reports no status — never an asserted
healthy. A run never overwrites thresholds a user configured.

Verdict semantics: `pass` means nothing to report; `warn` means
something exists but is inside the threshold; `fail` means the
threshold is crossed. For `unmeasured_costs` there is no warn: the
cost is either measured or it is not.

## AI cost budgets

- `POST /v1/managed-operations/cost-budgets` — one monthly budget
  per usage scope (`all` or one metric: `agent_execution`,
  `document_processed`, `llm_tokens`, `api_request`, `storage_gb`,
  `human_review_minutes`), with an alert percentage (default 80).
- `GET /v1/managed-operations/cost-budgets/status` — this month's
  real cost per budget, percent used, and `ok` / `alert` / `over` /
  `unknown`. `unknown` means the cost cannot be measured (a used
  metric has no rate); it is never reported as zero.

A budget is a guardrail, not a cap: nothing is blocked when it is
exceeded. The status says so; a human decides what to do.

## Standardized onboarding

- `POST /v1/managed-operations/onboarding-target` — the standard
  number of days a customer onboarding should take (1–90, default
  14). One target per organization.
- `GET /v1/managed-operations/onboarding` — the real onboarding
  checklist against that target: steps done / total, days elapsed,
  target date, and whether it is on track. No checklist yet means
  no report — `on_track: null`, not a guessed `true`.

The nine onboarding steps themselves are unchanged (migration 041);
this version adds the standard clock they are measured against.

## Service-delivery margin overview

`GET /v1/managed-operations/overview?period_start&end` combines the
health monitors, budget statuses, the margin report (reused
`computeMargin`: revenue from paid invoices, cost from measured
usage), and the onboarding report. It is a dashboard of measured
figures, not a claim about the business: margin is `null` and
`margin_known: false` while any used metric is unpriced.

## Security notes

- Every endpoint is tenant-scoped; the health checks count only the
  requesting tenant's rows. Dead-letter jobs with a NULL
  organization are platform-wide and are deliberately excluded from
  a tenant's `failed_jobs` check.
- Queues, routes, budgets, and targets are unique per organization;
  duplicates are 409, unknown exception types and bad scopes are 400.

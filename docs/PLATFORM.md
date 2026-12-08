# Multi-Product Agentic Operations Platform (v2.0.0)

The capstone version ties the platform together: a product catalog
with per-tenant enablement, resource quotas reported against live
counts, cross-product orchestrations, tiered usage pricing previews,
and one consolidated platform overview.

## Permissions

The platform console is Owner-only: reads and writes use
`organization:manage`. All writes are audited.

## Products

Seven products, seeded from the modules the platform actually has:

| Key | Module | Requires |
| --- | --- | --- |
| `load_to_invoice` | Load intake, documents, invoicing, billing | `loads:view` |
| `dispatch_operations` | Dispatch recommendations and conflicts | `dispatch:view` |
| `voice_operations` | Voice workflows and call records | `communications:view` |
| `tms_ecosystem` | Integration adapters, sync, health | `integrations:view` |
| `business_intelligence` | KPIs, trends, forecasts, recommendations | `intelligence:view` |
| `managed_operations` | Queues, routing, health, budgets | `service:view` |
| `enterprise` | Settings, audit, posture, compliance | `enterprise:view` |

- `GET /v1/platform/products/catalog` — the catalog.
- `GET /v1/platform/products` — the catalog with this tenant's
  enablement and config merged in. A product with no tenant row
  uses its `enabled_by_default` value; enterprise is off by default,
  the rest are on.
- `POST /v1/platform/products/:key/enable` and `/disable` —
  enabling requires the tenant to hold the product's permission;
  otherwise 403 with the missing permission named.
- `PATCH /v1/platform/products/:key/config` — per-product
  configuration, stored as JSON, returned with the product. Config
  is data, not behavior: no config key changes what the product
  does unless its own service reads it.

## Resource quotas

- `GET /v1/platform/quotas` — the tenant's limits (custom or
  platform defaults: 50 agents, 25 users, 20 integrations, 1000
  workflow executions per month, 100 GB storage).
- `PUT /v1/platform/quotas/:resource` — set a custom limit.
- `GET /v1/platform/quotas/report` — each limit against its live
  count: enabled agents, active users, connected integrations plus
  custom integrations, workflow executions this month, storage
  usage this month. Percent used and `over_limit` are reported;
  nothing is blocked. A quota is a report, not a hidden cap — if a
  limit ever becomes enforcing, that is a product decision to make
  explicitly, not something to discover from a failed request.

## Cross-product orchestrations

- `POST /v1/platform/orchestrations` — an ordered list of steps,
  each `{product_key, action}`. Steps are validated at creation:
  the product must exist and the action must be one the product
  supports.
- `POST /v1/platform/orchestrations/:id/run` — runs the steps in
  order against the tenant's real data and records each step's
  result. A step's product must be enabled for the tenant, or the
  run is refused with the product named.
- `GET /v1/platform/orchestrations/:id/runs` — the run history.

Supported actions (all read-only computations that already exist):

| Action | Runs |
| --- | --- |
| `bi.kpi` | Customer KPIs for the current month |
| `bi.recommendations` | Management recommendations |
| `managed.health` | All five health checks (refreshes them) |
| `managed.budgets` | Cost budget statuses |
| `enterprise.posture` | Security posture |
| `billing.preview` | Tiered pricing preview |

An orchestration is a named bundle of computations, not a workflow
engine: it does not move money, change a price, dispatch anything,
or write to a customer system. A failed step records its error and
the run is marked `failed`; the other steps still run.

## Tiered usage pricing

`GET /v1/platform/billing/price-preview` prices the current
month's real usage twice: once at the flat cost rates, once at the
tiered prices in `usage_price_tiers`. Tier ranges are inclusive
(0–1000, 1001–10000, 10001+ for agent executions) and volume
discounts apply per slice. Metrics with no flat rate report a null
flat cost and the total is null — never zero — while the tiered
total is still computed when tiers exist for those metrics.

The tiers are platform defaults, not a price list promise to any
customer: billing terms are contractual. The preview is a preview.

## Platform overview

`GET /v1/platform/overview` consolidates products, the quota
report, the price preview, health monitors, budget statuses, the
current month's KPIs, and the security posture into one measured
view. It is the v2.0.0 console: everything the platform knows
about one tenant, in one response, with nothing invented.

## Security notes

- Every endpoint is tenant-scoped and Owner-only; all writes are
  audited.
- Orchestrations run only read-only computations; a disabled
  product cannot be reached through an orchestration.
- Quotas never block silently; over-limit is a reported fact.

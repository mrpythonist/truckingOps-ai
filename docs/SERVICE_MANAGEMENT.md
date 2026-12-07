# Service Management — v0.9.1

The managed-service side of the platform: one service configuration
per customer, a human supervision queue, and SLA tracking. The tenant
reads its own service picture; the operations team (Platform Admin)
runs it.

## Service configuration

One `service_configs` row per organisation, created on first read with
defaults from the subscription plan:

| Plan | Supervision queue | Response target | Resolution target |
| ---- | ----------------- | --------------- | ----------------- |
| Starter | shared | 24 hours | 72 hours |
| Growth | shared | 8 hours | 48 hours |
| Professional | priority | 4 hours | 24 hours |
| Enterprise | dedicated | 1 hour | 8 hours |

No subscription means Starter defaults. Only a Platform Admin changes
a config (`PATCH /v1/admin/service-configs/:organizationId`); the
tenant reads its own (`GET /v1/service/config`).

## Supervision queue

Internal operations work — an exception, approval, support ticket,
payment follow-up, compliance task, load, or invoice that needs a
human operator. One open assignment per subject: creating a second
returns the existing one (`{data, created: false}`) instead of a
duplicate. The queue defaults to the organisation's configured queue.

Status machine: `pending -> assigned -> in_progress -> resolved`
(`pending` may also go straight to `in_progress` or `resolved`).
`resolved` is terminal (409 on further moves). Assigning requires an
assignee who is a Platform Admin — supervision work goes to operators,
never to a customer's own user.

Admin endpoints (all Platform Admin):

- `GET /v1/admin/service-configs` — all customers' configs.
- `PATCH /v1/admin/service-configs/:organizationId` — change a
  customer's config.
- `POST /v1/admin/organizations/:organizationId/supervision-assignments`
  — create an assignment for a customer. The organisation travels in
  the URL path, not the body: the tenant-context middleware rejects a
  body `organization_id` that differs from the caller's session.
- `PATCH /v1/admin/supervision-assignments/:id` — assign / move status.
- `GET /v1/admin/supervision-assignments` — all assignments, filterable
  by status, queue, organisation.
- `GET /v1/admin/supervision-queue` — open counts by queue and status,
  breached SLA count, and the breached subjects.

Tenant endpoints (`service:view` — Owner, Office/AR Clerk):

- `GET /v1/service/config`, `GET /v1/service/assignments`,
  `GET /v1/service/sla-events`, `GET /v1/service/support-history`.

## SLA tracking

Each subject gets two `sla_events` rows — `response` and `resolution`
— with `target_at` counted from the subject's creation time using the
config's SLA hours. Evaluation
(`POST /v1/admin/organizations/:organizationId/sla-events/evaluate`)
takes the subject's creation time and, when known, the response and
resolution times:

- Response/resolution recorded inside the target: `met`.
- Recorded past the target: `breached`, with `breached_at` set to the
  recorded time.
- Nothing recorded and the clock past the target: `breached`, with
  `breached_at` set to the target — the moment the breach happened.
- Otherwise: `open`.

Re-evaluation upserts the same rows, so an event's status follows the
latest facts; the target is recomputed from the current config.

## Support history

`GET /v1/service/support-history` lists the organisation's support
tickets with message counts. Tickets gained a `category` in this
version (`general`, `onboarding`, `integration`, `billing`,
`incident`, `feedback`) so the history — and the v0.9.4 support
center — can tell onboarding help from integration troubleshooting.

## Permissions

- `service:view` — Owner, Office/AR Clerk.
- `service:manage` — Platform Admin.

## Web

`/service` (portal): configuration, supervision assignments, SLA
events, support history. Linked from the portal navigation.

## What is not done

- No automatic assignment creation: agents and the approval center do
  not open supervision assignments by themselves yet — an operator
  creates them (the plumbing is the `POST .../supervision-assignments`
  endpoint).
- No round-robin or load balancing: assigning picks the named operator.
- No SLA notifications: a breach is recorded and visible in the queue
  overview, but nobody is paged.
- No scheduled SLA evaluation: evaluation runs when an operator (or a
  future job) calls the endpoint.

# Advanced TMS Ecosystem (v1.2.0)

The adapter registry, synchronization monitoring, and standardized
integration onboarding. This version organizes what already exists; it
does not pretend a new integration exists.

## Adapter registry

`integration_adapters` is the single list of what the platform can
connect to, with an honest status per adapter:

| Adapter | Status | Meaning |
| --- | --- | --- |
| Gmail, Outlook, inbound webhooks | `active` | Implemented and in use. |
| QuickBooks Online, Samsara, Motive | `beta` | Adapter implemented; live production use not verified. |
| McLeod, DAT, Truckstop | `planned` | Partnership-gated. No code, no credentials. |

A Platform Admin adds adapters (`POST /v1/admin/integrations/adapters`)
and moves them between statuses (`PATCH .../adapters/:key`). Moving an
adapter to `active` is a claim that it works — it must be backed by a
verified connection, not by this endpoint.

## Synchronization monitoring

A sync run is a record of a real synchronization
(`POST /v1/integrations/sync-runs`, `integrations:manage`): adapter,
status (`running` / `success` / `partial` / `failed`), records synced
and failed, error text. A run for a `planned` adapter is rejected
(409) — there is nothing to sync — and a run for a `retired` adapter
is rejected too.

`GET /v1/integrations/health` (`integrations:view`) computes health
per adapter from the last 30 days of runs:

- `healthy` — the most recent run succeeded and none failed in 30 days.
- `degraded` — the most recent run failed, or any run failed in 30 days.
- `unknown` — no run recorded. This is the honest default, not a
  failure: an adapter nobody has synced yet has no health to report.
- `not_applicable` — the adapter is `planned` or `retired`.
- `success_rate_30d` is `null` until a run has finished; `running`
  runs are excluded from the rate.

## Standardized onboarding

Every adapter category has a standard step list
(`GET /v1/integrations/onboarding/:adapterKey`): connect, verify,
test, confirm. Completing a step
(`POST .../onboarding/:adapterKey/steps/:stepKey`, `integrations:manage`)
records that a human did it, with who and when. A step can be marked
`skipped` instead of `done` — skipping is recorded, not hidden.

The TMS steps start with the partnership agreement and a sponsoring
design-partner customer: no McLeod/DAT/Truckstop work starts before
those exist. See `docs/TMS_RESEARCH.md` for what each partnership
would need.

## API

| Method | Path | Who |
| --- | --- | --- |
| GET | `/v1/admin/integrations/adapters` | Platform Admin |
| POST | `/v1/admin/integrations/adapters` | Platform Admin |
| PATCH | `/v1/admin/integrations/adapters/:key` | Platform Admin |
| GET | `/v1/integrations/adapters` | `integrations:view` (+ connection state) |
| POST | `/v1/integrations/sync-runs` | `integrations:manage` |
| GET | `/v1/integrations/sync-runs?adapter_key=&limit=` | `integrations:view` |
| GET | `/v1/integrations/health` | `integrations:view` |
| GET | `/v1/integrations/onboarding/:adapterKey` | `integrations:view` |
| POST | `/v1/integrations/onboarding/:adapterKey/steps/:stepKey` | `integrations:manage` |

## Mount-order note

The tenant router is mounted before the existing integrations router
in `app.ts`: that router's `/:provider` routes would otherwise swallow
the literal `/integrations/adapters`, `/health`, and `/sync-runs`
paths. Any future literal route under `/v1/integrations/*` must be
mounted the same way.

## Security notes

- Registry writes are Platform Admin only and audited. Sync-run and
  onboarding writes are tenant-scoped (`integrations:manage`) and
  audited with the organization attached.
- Sync runs record counts and errors only — no credentials, tokens,
  or message content.

# Tracking Integration Framework (v0.7.0)

Samsara and Motive adapters, encrypted provider credentials, sync runs,
and vehicle positions. This is the framework the Load Tracking Agent
(v0.7.1) builds on: it stores provider facts (where a vehicle was,
when) and deliberately does **not** decide anything about a load.

## Providers and auth

| Provider | Auth                                       | Endpoints used                                                                                                                                                                          |
| -------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Samsara  | API token (`Authorization: Bearer`)        | `GET /fleet/vehicles/locations` (paginated; keep paging while `pagination.hasNextPage` is true — a page can be empty while more pages exist)                                            |
| Motive   | Company API key (`X-API-Key`) or OAuth 2.0 | `GET /v1/vehicle_locations`; OAuth authorize `https://api.gomotive.com/oauth/authorize`, token `https://api.gomotive.com/oauth/token` (auth code TTL 10 minutes — exchange immediately) |

Endpoint paths were verified live against the official docs on
2026-12-05 (Samsara `developers.samsara.com/docs/vehicle-locations-1`
and `tms-gps-tracking`; Motive `developer.gomotive.com/changelog`).
The Motive v1 response shape is **not** verified against a live
account — the adapter parses defensively (array root, `data`, or
`vehicles`; per-vehicle `location` object or flat latitude/longitude)
and the stub tests use the field names from Motive's own changelog
summary. Neither provider publishes API pricing or rate limits; a
customer whose Samsara/Motive plan excludes API access gets a provider
403, which sync records as a failed run with the connection marked
`needs_reauth`, not a silent success.

No live Samsara or Motive account is connected: with no credentials
stored the connect/sync paths refuse honestly (409/503), and the base
URLs are env-overridable (`SAMSARA_API_BASE_URL`,
`MOTIVE_API_BASE_URL`, `MOTIVE_TOKEN_URL`) so tests point the adapters
at a local stub server.

## Data model (migration 031)

- `tracking_connections` — one per (organization, provider). Credentials
  (`api_key_encrypted`, `access_token_encrypted`,
  `refresh_token_encrypted`) are AES-256-GCM encrypted (same pattern as
  `integration_credentials` and `accounting_connections`); the API never
  returns them, and `serializeConnection` exposes only `has_credentials`.
  Status: `connected` / `disconnected` / `error` / `needs_reauth`.
- `tracking_sync_runs` — one row per sync: `running` → `succeeded` /
  `failed`, with `vehicles_seen`, `positions_stored`, `events_stored`
  (0 in this version — events are created by v0.7.1), `error`.
- `tracking_positions` — one row per vehicle sample: vehicle external
  id + name, latitude/longitude (CHECK constraints), speed mph, heading,
  `recorded_at` (provider timestamp), `raw` JSONB. Deduplicated by
  (organization, connection, vehicle, recorded_at): a provider
  re-delivering the same sample stores nothing twice.
- `tracking_events` — deduplicated provider events, unique on
  (organization, connection, provider_event_id). Empty in this version;
  v0.7.1 writes load-linked tracking events here.
- Permissions `tracking:view` / `tracking:manage` (Owner + Dispatcher).

## Sync behaviour

1. A sync always creates a run row first, so a failure is visible.
2. A provider 401/403 marks the connection `needs_reauth` and the run
   `failed`; a 500/429 fails the run and leaves the connection
   `connected` (transient, not a credential problem); a failed sync
   refuses nothing silently.
3. An empty provider response is a **successful** run with zero
   positions — no data is a fact, not an error.
4. A `needs_reauth` connection refuses to sync (409) until reconnected.
5. Motive OAuth access tokens refresh before expiry when a refresh
   token is stored (same pattern as the Gmail/QBO refresh paths).
6. Invalid samples (missing vehicle id, out-of-range coordinates,
   unparseable timestamp) are skipped, never stored.

## API

- `GET /v1/tracking/connections` — list (no credentials).
- `GET /v1/tracking/connections/:provider` — one connection.
- `POST /v1/tracking/connections/:provider/connect` — `{ api_key }`
  (min 8 chars), stores encrypted, status `connected`.
- `POST /v1/tracking/connections/:provider/disconnect` — deletes all
  stored credentials, status `disconnected`.
- `GET /v1/tracking/connections/motive/authorize` — Motive OAuth URL
  (503 until `MOTIVE_CLIENT_ID` is set). Samsara returns 400: it
  connects with an API token, not OAuth.
- `GET /v1/tracking/motive/callback` — root-mounted OAuth callback
  (signed state token, 10 min, same pattern as QBO/email).
- `POST /v1/tracking/connections/:provider/sync` — run one sync;
  returns `{ run_id, status, vehicles_seen, positions_stored, error }`.
- `GET /v1/tracking/connections/:provider/sync-runs` — recent runs.
- `GET /v1/tracking/positions/:vehicleExternalId` — latest positions
  for one vehicle, tenant-scoped.

## Security review

- Credentials are encrypted at rest and never returned by any endpoint
  or written to logs/audit details; tests assert the stored values
  contain no plaintext token.
- All routes are tenant-scoped and permission-gated (`tracking:view` /
  `tracking:manage`); a second organization sees no positions and no
  connection row (tested).
- The OAuth callback trusts only the signed state token; a wrong
  provider in the state is refused 403.
- Sync failures are recorded, not swallowed; a 401 never leaves a
  connection looking healthy.

## Verified

`apps/api/tests/tracking.test.ts` 11/11 against a local stub provider
server (`apps/api/tests/trackingStub.ts`): no-connection 409, encrypted
connect + sync storing 2 positions, dedupe on re-sync, provider 500 →
failed run + connection stays connected, provider 401 →
`needs_reauth` + sync refused, Motive API-key sync, Motive OAuth
authorize/callback + encrypted tokens + Bearer sync, Samsara authorize
refused, disconnect deletes credentials, cross-tenant isolation, short
key refused. Migration 031 applied on dev; `tests/migrations.test.ts`
updated (31 migrations, 45 permissions).

## Known limitations

- No live Samsara/Motive account; the adapters are stub-tested only.
- No webhook ingestion (providers support webhooks; sync is pull-only
  in this version).
- No vehicle-to-truck mapping yet: positions are keyed by provider
  vehicle id; v0.7.1 links them to loads via the dispatch assignment.
- Motive v1 response shape unverified against a live account (see above).
- No rate-limit backoff beyond recording the 429 as a failed run.

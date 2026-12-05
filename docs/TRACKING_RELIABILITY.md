# Tracking and Communication Reliability (v0.7.5)

Test battery for the failure modes the platform must survive —
missing GPS data, delayed updates, incorrect ETAs, communication
failures, duplicate events, unauthorized dispatch actions — and
validation of the escalation policies.

## Battery

`apps/api/tests/trackingReliability.test.ts` — 15 tests, all pass:

| Failure mode           | What is checked                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Missing GPS data       | Empty provider response → successful run, 0 positions, connection stays connected. Linked load with no positions → `no_data` alert, never a delay.      |
| Delayed updates        | 45-minute-old position → provider ETA unusable (`eta_stale`, never a delay). 90-minute-old position → warning `missing_checkin`.                        |
| Incorrect ETAs         | Past manual ETA + fresh position → warning `delay` at 90 min past, critical `delay` at 150 min past.                                                    |
| Communication failures | Provider 500 → failed run, connection stays connected. Provider 401 → connection `needs_reauth`. Provider 429 → failed run, connection stays connected. |
| Duplicate events       | Sync twice → each position stored once. Evaluate twice → one alert row.                                                                                 |
| Unauthorized dispatch  | Safety user → 403. Unauthenticated → 401. Owner → 201. Cross-tenant read → 404.                                                                         |
| Escalation policies    | 300-minute-old position → critical `missing_checkin`. Delivered load → open alerts resolved, no delay without an ETA.                                   |

The same scenarios are measured end-to-end by
`apps/api/scripts/measure-tracking-reliability.ts` (12 scenarios,
35 checks): see `docs/TRACKING_RELIABILITY_MEASUREMENTS.md` and
`docs/tracking-reliability-measurements.json`.

## Escalation policy (validated, not assumed)

- Missing check-in: warning after 60 minutes without a position,
  critical after 240 minutes.
- Delay: warning when a usable ETA is passed by more than 30
  minutes, critical when more than 120 minutes past.
- A provider ETA is unusable when the last position is more than 30
  minutes old — then `eta_stale` is raised and no delay is ever
  computed from it.
- A delivered load resolves its open alerts; its tracking status
  follows the load (`delivered`).
- One open alert per load and type (partial unique index): repeated
  evaluation never duplicates an alert, and repeated syncs never
  duplicate a position (vehicle + recorded_at).

## What is NOT covered by this battery

- No live Samsara/Motive account: every provider response comes
  from the local stub server. A real provider could return a shape
  the adapter parses differently (Motive v1 in particular is
  defensively parsed, not verified against a live account).
- No scheduled evaluator: evaluation is on demand
  (`POST /v1/loads/:id/tracking/evaluate`). A load whose position
  goes stale is not flagged until someone (or a future scheduler)
  evaluates it.
- No geofence arrival detection: stops carry no coordinates, so
  arrival is inferred from position age and ETA, not from a
  geofence crossing.
- No provider webhook path: sync is pull-only; a provider outage
  between syncs is invisible until the next sync run fails.
- No HOS check in dispatch (needs a live HOS feed).

## Security review

- The battery exercises authorization directly: a role without
  `dispatch:manage` is refused, unauthenticated requests are
  refused, and cross-tenant access returns 404 — no information
  about another tenant's assignments leaks.
- All scenarios run against synthetic test data on the test
  database; no real customer load, driver, or provider account was
  used.

## Verified

- `apps/api/tests/trackingReliability.test.ts` 15/15.
- Measurement script: 35/35 checks across 12 scenarios (100.0%).
- No migration in this version; no new permissions.

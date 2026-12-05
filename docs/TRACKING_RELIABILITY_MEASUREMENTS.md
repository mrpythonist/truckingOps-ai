# Tracking Reliability Measurements (v0.7.5)

Measured 2026-12-05 by `npm run measure:tracking-reliability`
(`apps/api/scripts/measure-tracking-reliability.ts`). Machine-readable
results: `docs/tracking-reliability-measurements.json`.

## Result

**35/35 checks correct (100.0%)** across 12 synthetic scenarios
run through the real API (test database, stub Samsara server,
`EMAIL_MODE=log`). Every scenario is synthetic test data; no real
customer load was used.

| Scenario                                | Checks |
| --------------------------------------- | ------ |
| missing-gps-empty-response              | 4/4    |
| missing-gps-no-data-alert               | 3/3    |
| delayed-updates-eta-stale               | 3/3    |
| delayed-updates-missing-checkin-warning | 2/2    |
| incorrect-eta-delay-warning             | 3/3    |
| incorrect-eta-delay-critical            | 2/2    |
| provider-500                            | 2/2    |
| provider-401                            | 2/2    |
| provider-429                            | 2/2    |
| duplicate-events-deduped                | 3/3    |
| unauthorized-dispatch-blocked           | 4/4    |
| escalation-policies                     | 5/5    |

## What the battery proves

- **Missing GPS data**: an empty provider response is a successful
  sync run with 0 positions (the connection stays connected); a
  linked load with no positions raises a `no_data` alert and never
  gets a delay invented for it.
- **Delayed updates**: a 45-minute-old position makes a provider ETA
  unusable (`eta_stale`, never a delay); a 90-minute-old position
  raises a warning `missing_checkin`.
- **Incorrect ETAs**: a past manual ETA with a fresh position raises
  a warning `delay` at 90 minutes past and a critical `delay` at 150
  minutes past.
- **Communication failures**: provider 500 and 429 fail the sync run
  but keep the connection; provider 401 marks it `needs_reauth`.
- **Duplicate events**: syncing twice stores each position once;
  evaluating twice opens one alert.
- **Unauthorized dispatch**: a Safety user is refused (403),
  unauthenticated is refused (401), the Owner can create (201), and
  a cross-tenant read is 404.
- **Escalation policies**: a 300-minute-old position escalates
  `missing_checkin` to critical; a delivered load resolves its open
  alerts and never gets a delay without an ETA.

## Failures

None.

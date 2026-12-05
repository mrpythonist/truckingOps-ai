# Load Tracking Agent (v0.7.1, Agent F)

Pickup/transit/delivery monitoring, missing check-in detection, delay
detection, exception alerts, ETA handling from available data only,
and tracking history.

## What it monitors

A `load_tracking` row (migration 032) links one load to one provider
vehicle (Samsara/Motive vehicle id from v0.7.0). Linking requires the
vehicle to have at least one stored position for the organization —
linking to a vehicle with no tracking data is refused (409), because
that would pretend monitoring exists where it does not. A load can be
linked once it is `approved` or dispatched; a `draft` load is refused.

## Detection rules

All rules live in `services/loadTrackingService.ts` and are mirrored
in pure functions in `apps/agents/load_tracking/detection.py` (same
constants, same messages). The agent graph
(`apps/agents/load_tracking/graph.py`, monitor → detect → alert →
review) runs the same rules and ends in `awaiting_approval` (alerts
raised), `monitoring` (clean), or `blocked` (no data). The graph never
changes a load's status, dispatches, or messages anyone.

| Rule             | Threshold                                                                                        | Alert             |
| ---------------- | ------------------------------------------------------------------------------------------------ | ----------------- |
| Missing check-in | No location update for 60 min while `picked_up`/`in_transit` (critical after 240 min)            | `missing_checkin` |
| Stale ETA        | Provider ETA with last position older than 30 min                                                | `eta_stale`       |
| Delay            | Usable ETA passed by more than 30 min grace, load not delivered (critical after 120 min overdue) | `delay`           |
| No data          | Linked vehicle has never reported a position                                                     | `no_data`         |

A "check-in" here is a fresh location update from the provider
vehicle. A GPS ping is not a driver check-in and is never presented
as one; the alert says "no location update", not "driver did not
check in".

## ETA handling — never invented

- `eta_at` is stored only from a real source: a provider payload or a
  dispatcher-set manual ETA (`POST /v1/loads/:id/tracking/eta`,
  `eta_source: 'manual'`). With neither, `eta_at` is null and
  `eta_source` is `'none'`.
- A provider ETA is usable only while the last position is fresher
  than 30 minutes. A stale provider ETA never fires a delay alert; it
  opens an `eta_stale` alert instead.
- A manual ETA is trusted until delivery — a human set it, and the
  human owns it.
- No ETA is computed from stale or missing data, and no ETA is
  extrapolated from speed or distance.

## Alerts

`tracking_alerts` (migration 032): one open alert per (load, type)
enforced by a partial unique index — re-evaluation updates the
existing open alert's message, never creates a second one. Statuses:
`open` → `acknowledged` → `resolved`. A delivered load resolves its
open alerts on the next evaluation. Each alert is also recorded as a
`tracking_events` row (`alert_<type>`, deduplicated by alert id) so
the tracking history is complete. Acknowledge/resolve are audited
(`tracking.alert_acknowledged`, `tracking.alert_resolved`).

`load_tracking.status` is monitoring metadata, not the load
lifecycle: `monitoring` / `no_data` / `exception` (any open alert) /
`delivered`. It never changes the load's own status.

## API

- `POST /v1/loads/:id/tracking/link` — `{ vehicle_external_id }`
  (201; 409 with no data or a non-linkable load status).
- `GET /v1/loads/:id/tracking` — tracking row + latest position +
  open/acknowledged alerts.
- `POST /v1/loads/:id/tracking/eta` — set a manual ETA.
- `POST /v1/loads/:id/tracking/evaluate` — refresh the last position
  and run all detectors; returns the evaluation result.
- `GET /v1/loads/:id/tracking/alerts` — alert history (`?status=`).
- `GET /v1/loads/:id/tracking/events` — tracking event history.
- `POST /v1/tracking/alerts/:id/acknowledge` and `/resolve`.

All routes are tenant-scoped and permission-gated (`tracking:view` /
`tracking:manage`).

## Security review

- Linking, ETA-setting, evaluation, and alert decisions all require
  `tracking:manage`; reads require `tracking:view`. Cross-tenant
  access returns 404 (tested).
- The agent graph takes structured input only; provider payload text
  is data, never an instruction — there is no instruction channel.
- Alert acknowledge/resolve are audited with the acting user.

## Verified

- `apps/api/tests/loadTracking.test.ts` 11/11: link starts monitoring,
  no-data link refused, draft link refused, fresh position evaluates
  clean with no ETA invented, stale position opens exactly one
  `missing_checkin` alert, manual past ETA opens a delay, stale
  provider ETA opens `eta_stale` and never a delay, acknowledge →
  resolve, delivered load resolves alerts, history lists alert events,
  cross-tenant 404.
- `apps/agents/tests/test_load_tracking.py` 10/10 (detection rules +
  graph + HTTP endpoint); full agent suite 75/75.
- Two real bugs found and fixed by the tests: evaluation kept a stale
  cached `last_position_at` instead of the newest stored position, and
  `load_tracking.status` stayed `monitoring` under a warning-level
  alert (it now reflects any open alert).
- Migration 032 applied on dev; `tests/migrations.test.ts` updated
  (32 migrations, 45 permissions, new tables).

## Known limitations

- No geofence arrival detection: stop addresses (`load_stops`) carry
  no coordinates in this version, so pickup/delivery are not inferred
  from positions — only from load status changes. A position near a
  stop is not presented as an arrival.
- No webhook push: evaluation runs on demand (`POST .../evaluate`) or
  after a sync; there is no scheduled evaluator yet.
- Provider ETAs are not yet captured: neither adapter returns an ETA
  field today, so `eta_source: 'provider'` is supported by the schema
  and rules but unpopulated until a provider payload carries one.
- The agent graph runs on structured input supplied by the caller; it
  does not fetch provider data itself.

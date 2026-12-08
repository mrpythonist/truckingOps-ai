# Advanced Dispatch Operations (v1.3.0)

Configurable dispatch optimization and operational conflict
detection. Nothing here dispatches a load: assignments are still
created through the base dispatch routes and still require human
approval before a load moves to `dispatched`.

## Dispatch profiles

One profile per organization (`dispatch_profiles`). No profile row
means the defaults — the v0.7.2 scoring, unchanged.

| Knob | Default | Range | Meaning |
| --- | --- | --- | --- |
| `live_load_penalty` | 10 | 0–50 | Points subtracted per live load the driver/truck already carries. |
| `no_trailer_penalty` | 10 | 0–50 | Points subtracted when no trailer is available. |
| `unknown_trailer_penalty` | 10 | 0–50 | Points subtracted when the trailer type is unrecorded. |
| `max_live_loads_per_driver` | 3 | 1–10 | Live loads counted for the workload penalty; also the over-assignment threshold. |
| `require_trailer` | false | — | When true, a combination with no compatible trailer is excluded instead of penalized. |
| `max_recommendations` | 5 | 1–20 | How many ranked combinations are returned. |

`GET /v1/dispatch/profile` (`dispatch:view`) returns the profile
with `is_default: true` when no row exists; `PUT /v1/dispatch/profile`
(`dispatch:manage`) upserts it. Updates are partial — untouched
knobs keep their values.

The profile applies to the base recommendations endpoint as well as
the advanced one, and to the assignment check, so a combination the
advanced endpoint excludes (for example under `require_trailer`) is
also refused by `POST /dispatch/assignments`.

## Score breakdown

Every recommendation now carries `score_breakdown`:

```json
{ "base": 100, "workload_penalty": 20, "equipment_penalty": 0 }
```

`score = max(0, base − workload_penalty − equipment_penalty)`.
Availability rules are unchanged and are not scored: an inactive
driver, an expired CDL or medical certificate, and an overlapping
live load still exclude a candidate outright.

## Conflict detection

`POST /v1/dispatch/conflicts/scan` (`dispatch:manage`) scans live
operations and records open conflicts. A second scan creates nothing
— an open conflict for the same organization, type, load, driver,
and truck is not duplicated.

| Type | Detected from |
| --- | --- |
| `schedule_overlap` | Pairs of live loads for the same driver or truck whose pickup→delivery windows overlap. |
| `expired_document` | A driver on a live load whose CDL or medical certificate has expired (one conflict per live load). |
| `over_assignment` | A driver or truck carrying more live loads than the profile's `max_live_loads_per_driver`. |
| `equipment_mismatch` | A live load whose trailer type cannot carry its equipment type (both sides known). |

`GET /v1/dispatch/conflicts?status=open|resolved`
(`dispatch:view`) lists them; `POST /v1/dispatch/conflicts/:id/resolve`
(`dispatch:manage`) marks one resolved with who and when. Resolving
an already-resolved conflict is a 409 — the record is not rewritten.

## Route and schedule constraints

The load's pickup→delivery window is the schedule constraint: it is
what overlap detection and the workload check run on. A load with no
dates cannot be overlap-checked, and the recommendation says so
(`window_unknown`) instead of pretending otherwise. There is no
routing engine in this version — no miles, no HOS computation, no
route optimization. A "route" here is the pickup→delivery window
plus the equipment the load needs.

## API

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/v1/dispatch/profile` | `dispatch:view` |
| PUT | `/v1/dispatch/profile` | `dispatch:manage` |
| GET | `/v1/dispatch/recommendations/:loadId/advanced` | `dispatch:view` |
| POST | `/v1/dispatch/conflicts/scan` | `dispatch:manage` |
| GET | `/v1/dispatch/conflicts?status=` | `dispatch:view` |
| POST | `/v1/dispatch/conflicts/:id/resolve` | `dispatch:manage` |

## Security notes

- All endpoints are tenant-scoped; a tenant sees only its own
  profile and conflicts. Writes are audited.
- Date comparisons use normalized `YYYY-MM-DD` strings: pg returns
  DATE columns as JS Date objects, and comparing a Date to a string
  silently never fires (the same trap documented in
  `dispatchService`).

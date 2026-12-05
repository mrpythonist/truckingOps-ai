# Phase 6 Checklist — Tracking, Dispatch & Communication Agents (v0.7.0–v0.7.5)

Objective: expand the managed operations workforce beyond document
processing.
Exit criteria: the platform can monitor available shipment information,
recommend dispatch actions, prepare operational communications and manage
exceptions with appropriate approvals.

## v0.7.0 Tracking Integration Framework — COMPLETE 2026-12-05

- [x] Integration adapter architecture (provider interface + Samsara/Motive clients in `services/trackingAdapter.ts`; sync service in `services/trackingService.ts`; routes in `routes/v1/tracking.ts`).
- [x] Research Samsara API (live 2026-12-05: `GET /fleet/vehicles/locations`, Bearer token, paginated `data[].location`; see `docs/TRACKING_INTEGRATION.md`).
- [x] Research Motive API (live 2026-12-05: `GET /v1/vehicle_locations`, `X-API-Key` or OAuth 2.0, auth code TTL 10 minutes; v1 response shape unverified against a live account, parsed defensively).
- [x] Secure OAuth/API authentication (AES-256-GCM encrypted credentials; Motive OAuth authorize/callback with signed state; Samsara API token; disconnect deletes credentials).
- [x] Retrieve authorized tracking data (sync pull: latest vehicle locations; positions stored with provider timestamp, deduped by vehicle + recorded_at).
- [x] Track synchronization status (`tracking_sync_runs`: running/succeeded/failed, vehicles_seen, positions_stored, error; connection status connected/disconnected/error/needs_reauth; last_sync_at).
- [x] Handle unavailable tracking data (no connection → 409; provider 401 → needs_reauth; provider 500/429 → failed run, connection stays connected; empty response → successful run with zero positions).

Verified: `tests/tracking.test.ts` 11/11 (stub provider server, no live
account); migration 031 applied on dev; `tests/migrations.test.ts`
updated (31 migrations, 45 permissions). See CHANGELOG [0.7.0] and
`docs/TRACKING_INTEGRATION.md`. Not done: no live provider account;
no webhooks; no vehicle-to-truck mapping (v0.7.1).

## v0.7.1 Load Tracking Agent — COMPLETE 2026-12-05

- [x] Pickup monitoring (link a load to a provider vehicle; latest position shown on the load page).
- [x] Transit monitoring (`POST /v1/loads/:id/tracking/evaluate` refreshes the last position and re-runs all detectors).
- [x] Delivery monitoring (a delivered load resolves its open alerts; tracking status becomes `delivered`).
- [x] Missing check-in detection (no location update for 60 min while picked_up/in_transit; critical after 240 min; the alert says "no location update", never "driver did not check in").
- [x] Delay detection (usable ETA passed by more than the 30 min grace; critical after 120 min overdue).
- [x] Exception alerts (`tracking_alerts`: one open alert per load+type; acknowledge/resolve; each alert recorded as a tracking event).
- [x] ETA handling based on available data (manual ETA or provider ETA only; provider ETA unusable once the last position is older than 30 min — it raises `eta_stale` and never a delay; no ETA is ever invented).
- [x] Tracking history (`GET /v1/loads/:id/tracking/alerts` and `/events`; load page shows status, last position, ETA and open alerts).

Verified: `tests/loadTracking.test.ts` 11/11; `apps/agents/tests/test_load_tracking.py` 10/10 (full agent suite 75/75); migration 032 applied on dev; `tests/migrations.test.ts` updated (32 migrations, 45 permissions). Two real bugs found and fixed by the tests (stale cached `last_position_at`; warning alerts not reflected in tracking status). See CHANGELOG [0.7.1] and `docs/LOAD_TRACKING.md`. Not done: no geofence arrival detection (stops carry no coordinates); no scheduled evaluator (evaluate is on demand); provider ETAs not yet captured by the adapters.

## v0.7.2 Dispatch Coordination Agent — COMPLETE 2026-12-05

- [x] Driver availability (active status, CDL and medical certificate not expired).
- [x] Truck availability (active status; no overlapping live load).
- [x] Equipment compatibility (load equipment vs trailer type when both known; mismatch excludes the combination).
- [x] Schedule conflict detection (pickup→delivery window overlap with another live load for the same driver/truck).
- [x] Load assignment recommendations (deterministic score + reasons; excluded candidates returned with reasons; top 5).
- [x] Dispatch instruction preparation (deterministic text from load, driver, truck, trailer, dates).
- [x] Approval-based dispatch (assignment → approval center → MFA step-up → load dispatched in the same decision transaction, only from `approved`; no direct dispatch endpoint).
- [x] Assignment history (`dispatch_assignment_events`: recommended, approval_requested, dispatched, rejected, cancelled).

Verified: `tests/dispatch.test.ts` 11/11; `tests/approvals.test.ts` 7/7 (no regression); `apps/agents/tests/test_dispatch_agent.py` 10/10 (full agent suite 85/85); migration 033 applied on dev (down/up round-trip); `tests/migrations.test.ts` updated (33 migrations, 47 permissions). Two real bugs found and fixed by the tests (approvals CHECK constraint missing `dispatch_assignment`; pg DATE objects breaking expiry checks). See CHANGELOG [0.7.2] and `docs/DISPATCH_COORDINATION.md`. Not done: no HOS check (needs a live HOS feed); no detention/layover awareness in scoring.

## v0.7.3 Broker Communication Agent — COMPLETE 2026-12-05

- [x] Incoming email classification (deterministic Phase 3 classifier; load linked by source message id, then load-number mention; unmatched mail recorded unlinked).
- [x] Load context retrieval (`GET /v1/loads/:id/communication-context`: status, dates, driver, truck, tracking, documents, missing list).
- [x] Status response preparation (status_update draft from real context only).
- [x] Pickup confirmation drafts (pickup_confirmation; missing date written as "not scheduled", never invented).
- [x] Delivery confirmation drafts (delivery_confirmation; missing POD reported honestly).
- [x] Missing information requests (missing_information draft lists real gaps).
- [x] Communication approval (draft → approval center → MFA step-up → logged via log-mode mailer; `edited` refused; rejection opens a load-linked exception).
- [x] Communication history (`GET /v1/communications/broker`, both directions; load page lists them).

Verified: `tests/brokerCommunication.test.ts` 11/11; `apps/agents/tests/test_broker_comms.py` 11/11 (full agent suite 96/96); migration 034 applied on dev (down/up round-trip); `tests/migrations.test.ts` updated (34 migrations, 49 permissions). One real bug found and fixed by the tests (exceptions CHECK constraint missing `unusual_broker_request`). See CHANGELOG [0.7.3] and `docs/BROKER_COMMUNICATION.md`. Not done: no live email sending; no manual link for unlinked mail; no attachment support.

## v0.7.4 Driver Communication Workflows — COMPLETE 2026-12-05

- [x] Driver communication preferences (channel, quiet hours, language, opt-out; per driver, full-replace PUT).
- [x] Approved message templates (created unapproved, unusable until approved; strict placeholder allowlist; unknown placeholder refused at creation).
- [x] Pickup/delivery/document-collection reminders (approved template when one exists, else documented platform default; document reminder names the real missing documents).
- [x] Escalation handling (quiet hours refused, opt-out refused + `communication_failed` exception, no contact refused + exception, inactive driver refused — never a silent skip).
- [x] Communication history (`GET /v1/communications/driver-messages` by driver/load/status; load page lists driver messages + draft pickup reminder action).
- [x] Approval before any send (`driver_message` subject, MFA step-up, `edited` refused; email via log-mode mailer, SMS/app recorded as logged — no provider wired).

Verified: `tests/driverCommunication.test.ts` 13/13; `apps/agents/tests/test_driver_comms.py` 8/8; `tests/migrations.test.ts` updated (35 migrations, 49 permissions — no new permissions). Migration 035 applied on dev; down/up round-trip verified on `truckingops_test`. One real bug found and fixed by the tests (locale-dependent date format in `fmtDate`, now ISO in TS and Python). See CHANGELOG [0.7.4] and `docs/DRIVER_COMMUNICATION.md`. Not done: no live SMS/app delivery; no driver reply channel; quiet hours in UTC only.

## v0.7.5 Tracking and Communication Reliability — COMPLETE 2026-12-05

- [x] Missing GPS data (empty provider response → successful run, 0 positions; linked load with no positions → `no_data` alert, never a delay).
- [x] Delayed updates (45-minute-old position → `eta_stale`, never a delay; 90-minute-old position → warning `missing_checkin`).
- [x] Incorrect ETAs (past manual ETA + fresh position → warning `delay` at 90 min past, critical at 150 min past).
- [x] Communication failures (provider 500/429 → failed run, connection stays connected; provider 401 → `needs_reauth`).
- [x] Duplicate events (sync twice → each position once; evaluate twice → one alert row).
- [x] Unauthorized dispatch actions (Safety → 403, unauthenticated → 401, Owner → 201, cross-tenant read → 404).
- [x] Escalation policies validated (missing check-in warning 60 min / critical 240 min; delay warning 30 min past ETA / critical 120 min; delivered load resolves open alerts).

Verified: `tests/trackingReliability.test.ts` 15/15; measurement script `npm run measure:tracking-reliability` 35/35 checks across 12 scenarios (100.0%), results in `docs/tracking-reliability-measurements.json`. No migration, no new permissions. See CHANGELOG [0.7.5] and `docs/TRACKING_RELIABILITY.md` + `docs/TRACKING_RELIABILITY_MEASUREMENTS.md`. Not done: no live provider account (stub only); no scheduled evaluator; no geofence arrival detection; no provider webhooks; no HOS check in dispatch.

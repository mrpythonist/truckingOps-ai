# Dispatch Coordination Agent (v0.7.2, Agent G)

Driver/truck availability, equipment compatibility, schedule conflict
detection, load assignment recommendations, dispatch instruction
preparation, approval-based dispatch, assignment history.

## Recommendations

`GET /v1/dispatch/recommendations/:loadId` ranks driver/truck/trailer
combinations for an approved load. The rules live in
`services/dispatchService.ts` and are mirrored in pure functions in
`apps/agents/dispatch_agent/recommend.py` (same constants, same
reasons). The agent graph (`apps/agents/dispatch_agent/graph.py`,
gather → check_conflicts → recommend → review) runs the same rules and
ends in `awaiting_approval` (a recommendation for a human) or
`blocked` (nothing available, or the load is not ready). The graph
never dispatches a load.

| Rule                                               | Effect                                               |
| -------------------------------------------------- | ---------------------------------------------------- |
| Driver status is not `active`                      | Excluded (`driver_inactive`)                         |
| CDL expired                                        | Excluded (`cdl_expired`)                             |
| Medical certificate expired                        | Excluded (`medical_cert_expired`)                    |
| Truck/trailer status is not `active`               | Excluded (`truck_not_active` / `trailer_not_active`) |
| Overlapping live load for the same driver or truck | Excluded (`schedule_conflict`)                       |
| Trailer type cannot carry the load's equipment     | Combination excluded (`equipment_mismatch`)          |
| Trailer type unknown / no trailer on file          | Compatible, -10 score, reason noted                  |
| Driver/truck already carry live loads (no overlap) | -10 per load, capped at 3 loads counted              |

Equipment compatibility is checked only when both sides are known:
`dry van` / `reefer` / `flatbed` / `step deck` (case-insensitive,
`van` matches `dry van`). An unknown side is compatible with a
penalty, never silently assumed. A schedule conflict is an overlap of
the load's pickup→delivery window with another live load's window
(`dispatched`, `picked_up`, `in_transit`). Loads without dates cannot
be overlap-checked; the recommendation says so.

The score (100 base, penalties above) is a deterministic ranking aid,
never a decision. Excluded candidates are returned with their reasons,
so a human can see why a driver or truck was not recommended.

## Assignments and approval-based dispatch

- `POST /v1/dispatch/assignments` saves a recommendation as an
  assignment (`recommended`). Availability is re-checked at creation:
  a recommendation computed minutes ago is not trusted blindly. One
  live assignment per load (partial unique index).
- `POST /v1/dispatch/assignments/:id/request-approval` creates the
  Approval Center row (`dispatch_assignment`) and moves the assignment
  to `pending_approval` in one transaction.
- Approving in the Approval Center (MFA step-up, `edited` refused)
  executes the dispatch **in the same decision transaction**
  (`dispatchService.applyDispatchApproval`): the assignment becomes
  `dispatched`, the load's driver/truck/trailer are set, and the load
  moves to `dispatched` — but only when the load is `approved`. Any
  other load status rolls the whole decision back and the approval
  stays pending. There is no endpoint that dispatches a load directly.
- Rejecting marks the assignment `rejected` and opens an
  `approval_rejected` exception linked to the load (the generic
  rejection path now resolves the load id for dispatch subjects too).
- `POST /v1/dispatch/assignments/:id/cancel` cancels a `recommended`
  or `pending_approval` assignment and frees the load.
- `dispatch_assignment_events` is the append-only history
  (recommended, approval_requested, dispatched, rejected, cancelled).
  Dispatch instructions are deterministic text built from the load,
  driver, truck, trailer, and dates — no LLM, no invented detail.

The load detail page shows assignments, the top recommendations, and
the request-approval action; it states plainly that dispatch executes
only after a human approves it.

## API

- `GET /v1/dispatch/recommendations/:loadId`
- `POST /v1/dispatch/assignments` — `{ load_id, driver_id, truck_id, trailer_id?, recommended_by?, instructions? }`
- `GET /v1/dispatch/assignments` (`?load_id=`) and `GET /v1/dispatch/assignments/:id` (with events)
- `POST /v1/dispatch/assignments/:id/request-approval`
- `POST /v1/dispatch/assignments/:id/cancel`

All routes are tenant-scoped and permission-gated (`dispatch:view` /
`dispatch:manage`, Owner + Dispatcher). The approval subject type
`dispatch_assignment` was added to the Approval Center and to the
`approvals.subject_type` CHECK constraint (migration 033).

## Security review

- No dispatch path bypasses the Approval Center: the only
  load-to-`dispatched` transition from an assignment runs inside the
  approval decision transaction, after the MFA step-up, and only for
  an `approved` load.
- `edited` decisions are refused for dispatch approvals (an edit
  stored on the approval would never reach the assignment).
- Approval policies (`approval_policies`) apply to `dispatch_assignment`
  like any other subject type.
- Cross-tenant access returns 404 (tested). Assignment creation
  re-validates availability; a stale recommendation cannot dispatch
  an unavailable driver.

## Verified

- `apps/api/tests/dispatch.test.ts` 11/11: full-score recommendation,
  expired CDL exclusion, schedule-conflict exclusion, reefer/dry-van
  mismatch, draft load refused, assignment creation with instructions
  and history + duplicate refused + load stays approved, unavailable
  combination refused, approval dispatches the load (MFA required,
  no-MFA 403) + rejection rejects the assignment and opens an
  exception linked to the load, `edited` refused, cancel frees the
  load, cross-tenant 404.
- `apps/api/tests/approvals.test.ts` 7/7 — no regression from the
  approvals.ts edits.
- `apps/agents/tests/test_dispatch_agent.py` 10/10 (rules + graph +
  HTTP endpoint); full agent suite 85/85.
- Two real bugs found and fixed by the tests: the `approvals`
  CHECK constraint did not list `dispatch_assignment` (request-approval
  failed 500), and pg DATE columns compare as `Date` objects, so the
  CDL/medical expiry checks silently never fired (now normalized to
  `YYYY-MM-DD`).
- Migration 033 applied on dev (down/up round-trip: the down file
  restores the old CHECK constraint); `tests/migrations.test.ts`
  updated (33 migrations, 47 permissions, new tables).

## Known limitations

- No HOS (hours-of-service) check: driver availability does not
  consider remaining drive time — that needs a live Motive/Samsara
  HOS feed and is future work.
- No detention/layover awareness in scoring: only live-load overlap
  and workload count.
- The agent graph runs on structured input supplied by the caller; it
  does not fetch fleet records itself.
- Equipment compatibility is by recorded type only; a trailer with no
  recorded type is treated as compatible with a penalty.

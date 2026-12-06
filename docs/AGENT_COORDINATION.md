# Agent Coordination (v0.8.4)

Agent Coordination keeps ten agents from tripping over each other.
Four mechanisms, one rule each: nobody overwrites blind, nothing is
done twice, exactly one claimer wins, and every exception has a named
destination (or honestly has none).

## The four mechanisms

### 1. Shared workflow state — optimistic concurrency

One versioned value per organisation, subject, and key
(`shared_workflow_state`). A writer passes the version it read; a
stale version is refused with 409 and the stored value is untouched.
Writing without an expected version increments the version each
time. There is no blind overwrite anywhere in the module.

### 2. Agent handoffs — a visible lifecycle

Work passed from one agent to another for one subject
(`agent_handoffs`): `pending` → `accepted` → `completed`, or `failed`
at any point before completion. Completed and failed are terminal;
skipping a step is refused (409). A handoff must go to a different
agent, and both agents must be known agent-service graph keys.

### 3. Agent tasks — duplicate prevention and atomic claims

`agent_tasks` carries a dedupe key that is unique per organisation:
creating the same key twice returns the existing task (`created:
false`) instead of a second row — two agents racing to create the
same work end up with one task. Claiming is atomic (`UPDATE ...
WHERE status = 'pending' RETURNING`): exactly one claimer wins, the
rest get 409. Task lifecycle: `pending` → `claimed` → `completed` /
`failed`; completed and failed are terminal.

### 4. Exception routing — a named destination, or none

`exception_routes` maps an exception type to a role or a named user
(one row per organisation + type; at most one default route per
organisation). Routing an exception resolves the exact type first,
then the default route. A role route assigns the first active user
holding that role; a user route assigns that user directly. When no
route exists, routing returns `route: null` and the exception stays
open and unassigned — honest, not a silent default.

## Recovery

A failed workflow execution is never rewritten. Recovery creates a
NEW execution row for the same workflow (and load/invoice), linked
to the failed one via `recovered_from_id`; the original stays
`failed`. Only a failed execution can be recovered (409 otherwise).
`GET /v1/coordination/workflow-executions/:id` returns the execution
with its agent executions, so the full history of a workflow is
traceable.

## Data

Migration 040 (`db/migrations/040_agent_coordination.sql`):

- `shared_workflow_state`, `agent_handoffs`, `agent_tasks`,
  `exception_routes` (see above for constraints).
- `workflow_executions.recovered_from_id` (nullable FK to the same
  table).
- Permissions: `coordination:view` (Owner, Dispatcher, Office/AR
  Clerk, Safety), `coordination:manage` (Owner + Dispatcher).

## Endpoints

All under `/v1/coordination`, all tenant-scoped; reads require
`coordination:view`, writes require `coordination:manage`.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/state` | Set a shared state value (with optional `expected_version`) |
| GET | `/state` | Read shared state (`subject_type`, `subject_id`, optional `state_key`) |
| POST | `/handoffs` | Create a handoff |
| GET | `/handoffs` | List handoffs, filter by `status` / `to_agent` / `from_agent` |
| POST | `/handoffs/:id/accept` | pending → accepted |
| POST | `/handoffs/:id/complete` | accepted → completed |
| POST | `/handoffs/:id/fail` | → failed |
| POST | `/tasks` | Create a task (dedupe: returns `{data, created}`) |
| GET | `/tasks` | List tasks, filter by `status` / `agent` |
| POST | `/tasks/:id/claim` | Atomically claim a pending task |
| POST | `/tasks/:id/complete` | claimed → completed |
| POST | `/tasks/:id/fail` | claimed → failed |
| POST | `/exception-routes` | Set (upsert) a route for an exception type |
| GET | `/exception-routes` | List routes |
| POST | `/exceptions/:id/route` | Route an exception via its route |
| GET | `/workflow-executions` | Execution history, latest first |
| GET | `/workflow-executions/:id` | One execution with its agent executions |
| POST | `/workflow-executions/:id/recover` | Recover a failed execution (new row) |

## Python mirror — `apps/agents/coordination/`

Pure functions in `rules.py` (`build_dedupe_key`,
`validate_handoff`, `can_transition_handoff`,
`can_transition_task`, `resolve_route`, `is_stale_version`) mirror
the API rules. Coordination is a shared-state service the agents
call, not an agent that runs, so there is no graph and no catalog
entry.

## Web

`/coordination` (nav: Coordination): pending tasks with a Claim
action, pending handoffs with an Accept action, and the configured
exception routes.

## Verified

- `apps/api/tests/coordination.test.ts` (10) — all pass: shared-state
  versioning and stale-write refusal, handoff lifecycle and
  validation, task dedupe and atomic claim, exception routing by
  role with default fallback and the no-route case, recovery with
  the original staying failed, execution history, Dispatcher-manage
  / Office-view-only, cross-tenant isolation.
- `apps/agents/tests/test_coordination.py` (6) — all pass; full
  agent suite 150/150. `tests/migrations.test.ts` updated (40
  migrations, 56 permissions). Migration 040 applied on dev; down/up
  round-trip verified on `truckingops_test`.
- Measurement script `scripts/measure-coordination.ts` (`npm run
  measure:coordination`): **42/42 checks correct (100.0%) across 12
  synthetic scenarios** — results in
  `docs/coordination-measurements.json`, summary in
  `docs/COORDINATION_MEASUREMENTS.md`.

## Bugs found by the tests

- **One flaky failure, not a bug**: the first coordination run
  showed 1 failure in the Dispatcher/Office test, which passed on
  re-run — the known pre-existing TOTP window flip in test logins
  (the same flake noted in earlier phases), not a coordination
  regression.

## Known limitations

- Handoffs and tasks are created by API callers (or a future agent
  step); no agent graph creates them automatically yet — the
  coordination service is the plumbing the agents will use, not a
  scheduler.
- Exception routing by role assigns the earliest-created active
  holder; there is no round-robin or load balancing.
- Shared state has no TTL or expiry: a stale key stays until a
  writer replaces it.
- The down migration for 040 removes both coordination permissions,
  the four tables, and the recovery column; stored state, handoffs,
  tasks, and routes are lost with it.

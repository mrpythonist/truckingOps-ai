# Document Collection Automation (v0.5.4)

Missing paperwork becomes an assigned task with a prepared follow-up
message, and the task tracks itself until the document arrives.

## Tasks

`POST /v1/collection-tasks/generate` (body: `load_id`) reads the
load's paperwork checklist and opens one task per required-but-missing
document type. Re-running is safe: an open task for the same load +
type is returned as existing, never duplicated.

Each task carries:

- `document_type` (rate_confirmation, bol, pod, invoice),
- the assignee: POD/BOL go to the load's driver, rate confirmations to
  the broker, invoices to the office (the office prepares them). When
  the load has no driver or broker assigned, the task goes to the
  office instead of to nobody. The assignee label is denormalized onto
  the task so the queue stays readable.
- `due_at`: 48 hours from creation.
- `message_draft`: the prepared follow-up, in plain human language.
- `message_status`: `draft` until a human approves it.
- `discrepancy_id`: the open discrepancy that flagged the gap
  (`missing_pod` for POD, `incomplete_paperwork` for the rest), when
  one exists.

Task statuses: `open` → `in_progress` → `waiting` → `completed`
(`cancelled` from any open state). Illegal jumps are rejected with a 409.

## Messages: drafts only, approval is the gate

No mail provider is wired in this version (`EMAIL_MODE=log`), so the
system never sends anything. The flow is:

1. The task holds the message as a `draft`.
2. A human approves it: `POST /v1/collection-tasks/:id/message/approve`
   (`documents:process`, audit-logged). Approving twice is a 409.
3. The approved message is handed to the office to send out of band
   (phone, email, or driver-app message). There is no send endpoint in
   this version: sending is a manual office action until a mail
   provider is wired.

An unapproved draft must never be used. The approval audit entry
records that no mail provider is wired.

## Auto-completion

When a document of the task's type matches the load — through the
match endpoint or the pipeline job — every open task for that load +
type completes automatically, and its linked discrepancy resolves
with it. Collection status is therefore a live view of the paperwork,
not a list someone has to reconcile by hand.

## Endpoints

- `POST /v1/collection-tasks/generate` — generate tasks for a load (`documents:process`).
- `GET /v1/collection-tasks` — the queue, filterable by `load_id`, `status`, `assignee_type` (`documents:view`).
- `GET /v1/collection-tasks/:id` — one task (`documents:view`).
- `PATCH /v1/collection-tasks/:id` — change status (`documents:process`).
- `POST /v1/collection-tasks/:id/message/approve` — approve the prepared message (`documents:process`).
- `GET /v1/loads/:id/collection` — the load's checklist, tasks, and counts (`loads:view`).

No new permissions were added for this version; it reuses
`documents:view`, `documents:process`, and `loads:view`.

## Python agent mirror

`apps/agents/document_agent/collection.py` mirrors the rules as pure
functions over plain dicts: `resolve_assignee`, `draft_message`,
`tasks_for_missing_paperwork` (with the 48-hour due window), and
`collection_summary`. Tested in
`apps/agents/tests/test_document_collection.py` (4 tests).

## Testing

- `apps/api/tests/collection.test.ts` (9 tests): task generation with
  the right assignees and drafts, dedupe on re-generate, office
  fallback for unassigned loads, message approval (and double-approval
  409), status transitions (and illegal-jump 409), auto-completion on
  POD match with discrepancy resolution, collection summary counts,
  404/cross-tenant handling, and pipeline-job auto-completion of the
  BOL task.
- Migration 024 round-trip verified on dev; `tests/migrations.test.ts`
  expects twenty-four migrations and the new table.

## Known limitations

- No send endpoint and no mail provider: approved messages leave the
  system by hand. Delivery is not tracked.
- Due dates are a flat 48 hours; no business-day or per-broker SLA yet.
- One task per missing type per load: a second reminder for the same
  missing document is a new manual task, not an automatic escalation.

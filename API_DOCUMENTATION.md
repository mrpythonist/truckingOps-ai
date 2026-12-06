# API Documentation

Status: **PLANNED. No endpoint in this document is implemented.** Phase 0 produced a contract for Phase 1 to build against. Every endpoint below is labelled PLANNED until it exists, is tested, and is listed as implemented in [PROJECT_STATUS.md](PROJECT_STATUS.md) and [CHANGELOG.md](CHANGELOG.md).

## 1. General contract

- **Base URL (planned):** `https://api.truckingops.ai/v1` for production; `http://localhost:3001/v1` for local development. The version prefix is part of the URL. Breaking changes require a new version.
- **Transport:** HTTPS only in any non-local environment. HTTP is accepted only on localhost.
- **Format:** JSON everywhere. Requests with a body send `Content-Type: application/json`. Responses are JSON.
- **Authentication:** bearer token (session token or API key) in the `Authorization: Bearer <token>` header. Details in section 2.
- **Tenant resolution:** the tenant is derived from the authenticated session, never from a client-supplied `organization_id` parameter. A request that names another organization in the body is rejected.
- **Error shape (all errors):**

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable explanation of what went wrong.",
    "details": [{ "field": "total_rate_cents", "issue": "must be a positive integer" }],
    "request_id": "req_01J..."
  }
}
```

- **Error codes:** `VALIDATION_ERROR` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409, including duplicate idempotency key with a different payload), `RATE_LIMITED` (429), `INTERNAL_ERROR` (500), `INTEGRATION_ERROR` (502, an upstream provider failed; the provider's raw error is never forwarded to the client).
- **Pagination:** list endpoints accept `?page=` (default 1) and `?per_page=` (default 25, maximum 100) and return:

```json
{
  "data": [ ... ],
  "pagination": { "page": 1, "per_page": 25, "total": 132, "total_pages": 6 }
}
```

- **Filtering and sorting:** list endpoints accept documented `status`, `from`, and `to` filters. Sorting is `?sort=created_at&order=desc` unless stated otherwise.
- **Idempotency:** `POST` endpoints that create business records or cause external effects accept an `Idempotency-Key` header. Replaying the same key with the same payload returns the original response with status `200` and no duplicate record. Replaying the same key with a different payload returns `409 CONFLICT`. Keys are scoped per organization and retained for at least 30 days.
- **Rate limiting:** per-organization and per-token limits, returned in `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` headers. Exceeding the limit returns `429 RATE_LIMITED`.
- **Request IDs:** every response carries `X-Request-Id`; include it when reporting a problem.

## 2. Authentication and authorization (PLANNED)

| Endpoint | Method | Purpose | Required permission |
|---|---|---|---|
| `/auth/register` | POST | Create an organization and its first owner user (onboarding flow only) | none (public, rate-limited) |
| `/auth/login` | POST | Email and password sign-in; returns a session token | none |
| `/auth/logout` | POST | Invalidate the current session token | authenticated |
| `/auth/refresh` | POST | Exchange a refresh token for a new session token | valid refresh token |
| `/auth/me` | GET | Current user, organization, and permissions | authenticated |
| `/auth/password/reset-request` | POST | Request a password reset email | none (public, rate-limited) |
| `/auth/password/reset` | POST | Complete a password reset with a token | valid reset token |

Authorization is role-based. Roles in v1: Owner, Dispatcher, Office/AR Clerk, Safety, Platform Admin. Permission keys are checked on every endpoint, not just role names. Examples: `loads:approve` is required to approve a load draft; `invoices:submit` is required to submit an invoice; `integrations:manage` is required to connect or disconnect an integration. A Dispatcher can view loads and drivers but cannot approve invoices or see payment detail by default. A Safety user can view compliance flags but cannot see financial surfaces. The full permission matrix is defined during Phase 1 implementation and recorded here when it exists; the roles above are the design, not a delivered matrix.

## 3. Tenants, users, and fleet (implemented v0.2.4 and v0.3.1, except where noted)

Implemented: organization profile, user invite/list/role-change/deactivate, and full CRUD for fleets, trucks, trailers, drivers, brokers, and customers. Not yet implemented: `GET /roles`, `GET /users/:id` and generic `PATCH /users/:id` (role changes use `PATCH /users/:id/role`), and `GET /drivers/:id/documents` (Phase 4, with documents).

| Endpoint | Method | Purpose |
|---|---|---|
| `/organizations/me` | GET | Current organization profile |
| `/organizations/me` | PATCH | Update organization profile (Owner only) |
| `/users` | GET | List users in the organization |
| `/users` | POST | Invite a user (Owner only) |
| `/users/:id` | GET / PATCH | View or update a user |
| `/users/:id` | DELETE | Deactivate a user (soft delete; Owner only) |
| `/roles` | GET | List roles and their permissions |
| `/fleets` | GET / POST | List and create fleets |
| `/fleets/:id` | GET / PATCH / DELETE | Manage one fleet |
| `/trucks` | GET / POST | List and create trucks |
| `/trucks/:id` | GET / PATCH / DELETE | Manage one truck |
| `/trailers` | GET / POST | List and create trailers |
| `/trailers/:id` | GET / PATCH / DELETE | Manage one trailer |
| `/drivers` | GET / POST | List and create drivers |
| `/drivers/:id` | GET / PATCH / DELETE | Manage one driver |
| `/drivers/:id/documents` | GET | Documents linked to a driver (DQF view) |
| `/brokers` | GET / POST | List and create brokers |
| `/brokers/:id` | GET / PATCH / DELETE | Manage one broker |
| `/customers` | GET / POST | List and create direct customers |
| `/customers/:id` | GET / PATCH / DELETE | Manage one customer |

## 4. Loads (PLANNED)

| Endpoint | Method | Purpose |
|---|---|---|
| `/loads` | GET | List loads, filter by `status`, `broker_id`, `driver_id`, `from`, `to` |
| `/loads` | POST | Create a load manually (bypasses the intake agent; still validated) |
| `/loads/:id` | GET | One load with stops, rate confirmation, documents, and status history |
| `/loads/:id` | PATCH | Update a load (creates an audit record; changing an approved load requires a new approval) |
| `/loads/:id/stops` | GET / POST | List and add stops |
| `/loads/:id/cancel` | POST | Cancel a load (human action; cancels the workflow execution) |
| `/loads/:id/duplicates` | GET | Duplicate candidates for this load, with match reasons |
| `/loads/:id/activity` | GET | Activity and audit history for this load |

Load statuses: `draft`, `pending_approval`, `approved`, `dispatched`, `picked_up`, `in_transit`, `delivered`, `invoiced`, `paid`, `cancelled`, `exception`. Transitions are enforced server-side; an illegal transition returns `409 CONFLICT`. The API never accepts a status change that skips a required approval.

## 5. Documents (implemented v0.5.0; classification, extraction, and matching in v0.5.1–v0.5.3)

| Endpoint | Method | Purpose |
|---|---|---|
| `/v1/documents` | GET | List documents, filter by `type`, `load_id`, `malware_scan_status`, `search` (filename) |
| `/v1/documents/upload` | POST | Upload a document (multipart field `file`; optional `type`, `load_id`, `driver_id`, `truck_id`) |
| `/v1/documents/:id` | GET | Document metadata |
| `/v1/documents/:id/preview` | GET | Inline file bytes (clean scan required) |
| `/v1/documents/:id/download` | GET | File bytes as an attachment (clean scan required) |
| `/v1/documents/:id/versions` | GET | Version history, newest first |
| `/v1/documents/:id/versions` | POST | Upload a revised file as a new version (multipart field `file`) |
| `/v1/documents/:id/classify` | POST | Classify the document (rules; `documents:process`) |
| `/v1/documents/:id/classification` | GET | Latest classification, or `null` |
| `/v1/documents/:id/classifications` | GET | Classification history |
| `/v1/documents/:id` | PATCH | Correct the document type manually (`documents:process`) |
| `/v1/documents/:id/extract` | POST | Extract fields for the classified type (rules; `documents:process`; 409 for `unknown`/`other`) |
| `/v1/documents/:id/extraction` | GET | Latest extraction (`validated` / `needs_review` / `rejected`), or `null` |
| `/v1/documents/:id/extractions` | GET | Extraction history |
| `/v1/documents/:id/match` | POST | Match the document to a load by extracted load number (`documents:process`) |
| `/v1/documents/:id/matches` | GET | Match history |
| `/v1/loads/:id/paperwork` | GET | Required-document checklist, matched documents, open discrepancies (`loads:view`) |
| `/v1/loads/:id/discrepancies/refresh` | POST | Recompute load-level discrepancies (`loads:edit`) |
| `/v1/discrepancies` | GET | Discrepancy queue, filter by `load_id`, `document_id`, `status`, `type` |
| `/v1/discrepancies/:id/resolve` | POST | Resolve one discrepancy (`documents:process`) |
| `/v1/discrepancies/:id/dismiss` | POST | Dismiss one discrepancy (`documents:process`) |
| `/v1/collection-tasks/generate` | POST | Generate one task per missing required document on a load (`documents:process`) |
| `/v1/collection-tasks` | GET | Task queue, filter by `load_id`, `status`, `assignee_type` |
| `/v1/collection-tasks/:id` | GET / PATCH | One task / change its status (`documents:process` to write) |
| `/v1/collection-tasks/:id/message/approve` | POST | Approve the prepared message (`documents:process`; nothing is sent by the system) |
| `/v1/loads/:id/collection` | GET | Checklist, tasks, and counts for a load (`loads:view`) |
| `/v1/documents/:id` | DELETE | Soft-delete a document (`documents:delete`) |
| `/v1/documents/:id/purge` | POST | Hard purge: every stored version plus the rows (`documents:delete`) |
| `/v1/documents/retention-policies` | GET / POST | List / create-or-replace a retention policy (`documents:delete` to write) |
| `/v1/documents/retention/apply` | POST | Soft-delete or purge documents past their retention deadline |

Upload limits (implemented): maximum file size 10 MB per file (the same
cap as email attachments in Phase 3; the 25 MB figure in the Phase 0 plan
was reduced to match it); allowed types PDF, plain text, PNG, JPEG, TIFF,
BMP. The declared MIME type must match the file's magic bytes. Files are
malware-scanned before processing; a file that fails the scan is
quarantined and never processed, and a file with no scanner configured
stays `pending` and is equally blocked. Identical bytes re-uploaded in
the same organization return the existing document (`duplicate: true`).
See [SECURITY.md](SECURITY.md) and [docs/DOCUMENT_INFRASTRUCTURE.md](docs/DOCUMENT_INFRASTRUCTURE.md).

## 6. Invoices and payments (implemented v0.6.0; rate verification in v0.6.1, PDF generation in v0.6.3, submission in v0.6.5)

| Endpoint | Method | Purpose |
|---|---|---|
| `/invoices` | GET | List invoices, filter by `status`, `load_id` |
| `/invoices` | POST | Create an invoice draft from a delivered load |
| `/invoices/sweep-overdue` | POST | Move sent/due invoices to due/overdue by due date |
| `/invoices/:id` | GET | One invoice with line items, payments, history, paid/balance |
| `/invoices/:id` | PATCH | Edit a draft invoice (line items and/or dates; totals recomputed) |
| `/invoices/:id/pdf` | GET | Printable PDF (paginated, DRAFT-marked while draft/pending_approval; void invoices refused) |
| `/invoices/templates` | GET, POST | List/create invoice templates (one per customer + one org default) |
| `/invoices/templates/:id` | GET | One template |
| `/invoices/:id/submit-for-approval` | POST | draft -> pending_approval; gated on a rate check with no open discrepancies and a ready packet — only the current check/run counts, so a corrected draft and a clean re-check open the gate (v0.6.6) |
| `/invoices/:id/approve` | POST | 409 — drafts are approved only through the approval center (`POST /approvals/:id/decide`, MFA step-up) |
| `/invoices/:id/return-to-draft` | POST | pending_approval -> draft |
| `/invoices/:id/void` | POST | Void an invoice (draft/pending_approval/approved; audited; load returns to delivered) |
| `/invoices/:id/dispute` | POST | sent/due/overdue -> disputed (note required) |
| `/invoices/:id/resolve-dispute` | POST | disputed -> sent |
| `/invoices/:id/rate-check` | POST | Verify the invoice against its current rate confirmation (v0.6.1) |
| `/invoices/:id/rate-check` | GET | Latest rate verification and its discrepancies |
| `/invoices/:id/rate-checks` | GET | Rate verification history |
| `/invoices/:id/rate-discrepancies/:discrepancyId/resolve` | POST | Resolve a rate discrepancy with a note |
| `/invoices/:id/rate-discrepancies/:discrepancyId/dismiss` | POST | Dismiss a rate discrepancy with a note |
| `/invoices/:id/readiness` | POST | Check the invoice packet is complete (v0.6.2) |
| `/invoices/:id/readiness` | GET | Latest readiness run and its gaps |
| `/invoices/:id/readiness-checks` | GET | Readiness history |
| `/invoices/:id/readiness-gaps/:gapId/resolve` | POST | Resolve a readiness gap with a note |
| `/invoices/:id/readiness-gaps/:gapId/dismiss` | POST | Dismiss a readiness gap with a note |
| `/invoices/:id/submissions` | POST | Request a submission (v0.6.5): approved invoices only; creates the submission and its approval-center row (`invoice_submission`) |
| `/invoices/:id/submissions` | GET | Submission history for the invoice |
| `/invoices/:id/submissions/:submissionId` | GET | One submission with its attempts |
| `/invoices/:id/submissions/:submissionId/retry` | POST | Re-attempt a failed submission (approval already happened) |
| `/invoices/:id/submissions/:submissionId/cancel` | POST | Cancel a pending submission (closes its approval) |
| `/invoices/:id/mark-sent` | POST | Confirm the broker/factor received a submitted invoice (submitted -> sent) |
| `/invoices/:id/payments` | POST | Record a payment against an invoice (submitted/sent/due/overdue only) |
| `/invoices/:id/history` | GET | Append-only status history |
| `/payments/ar-aging` | GET | AR aging report (v0.8.0): buckets 0-30 / 31-45 / 46-60 / 60+ days overdue from real due dates, plus not-due and unaged (no due date); balance = total minus received payments |
| `/payments/overdue` | GET | Invoices past due with a balance, most overdue first (v0.8.0) |
| `/payments/followups` | POST | Prepare a draft payment follow-up from invoice facts (v0.8.0): 409 without a due date, balance due, or billing email; 409 for a duplicate open follow-up of the same kind |
| `/payments/followups` | GET | List follow-ups, filter by `invoice_id`, `status` |
| `/payments/followups/due` | GET | Draft follow-ups scheduled for today or earlier (v0.8.0) |
| `/payments/followups/:id` | GET | One follow-up |
| `/payments/followups/:id/request-approval` | POST | Draft -> pending_approval in the Approval Center (`payment_followup`, MFA step-up; approval logs the message, never sends it) |
| `/payments/followups/:id/escalate-dispute` | POST | Invoice -> disputed + `payment_dispute` exception (note required) |
| `/payments/followups/:id/cancel` | POST | Cancel a draft or pending follow-up |

Invoice statuses: `draft`, `pending_approval`, `approved`, `submitted`, `sent`, `due`, `overdue`, `paid`, `disputed`, `void`. The due-date clock starts at invoice issue (issue date + payment terms from the rate confirmation), never at delivery alone. `paid` is reached only when recorded payments cover the total. Aging buckets (`current`, `0-30`, `31-45`, `46-60`, `60+`) are derived from the due date on every invoice response. The v0.8.0 AR aging report uses the same buckets with explicit definitions: 0-30, 31-45, 46-60, and 60+ (more than 60 days overdue); invoices not yet due are `not_due` and invoices with no due date are `unaged` — neither is ever placed in an overdue bucket.

## 7. Compliance monitoring (implemented v0.8.1)

Flags only — never a compliance verdict or certification. Every flag carries its source table and row, the rule that fired, and a named human owner.

| Endpoint | Method | Purpose |
|---|---|---|
| `/compliance/evaluate` | POST | Run the evaluation: flags expiring/missing documents, open named-owner tasks (one open task per subject + kind, never duplicated), evaluation row (v0.8.1) |
| `/compliance/evaluations` | GET | Evaluation history, latest first (v0.8.1) |
| `/compliance/documents` | POST | Record a document (exactly one of driver / truck / trailer; subject must exist in the tenant) |
| `/compliance/documents` | GET | List documents, filter by subject |
| `/compliance/tasks` | POST | Create a manual task |
| `/compliance/tasks` | GET | List tasks, filter by `status`, `kind`, subject |
| `/compliance/tasks/:id` | GET | One task |
| `/compliance/tasks/:id/start` | POST | open -> in_progress |
| `/compliance/tasks/:id/complete` | POST | -> done (terminal; further moves refused with 409) |
| `/compliance/tasks/:id/dismiss` | POST | -> dismissed (terminal) |
| `/compliance/tasks/:id/escalate` | POST | Open a `compliance_flag` exception (severity high) assigned to the named owner; the task stays open — escalation is not resolution |
| `/compliance/drivers/:id/qualification-file` | GET | Checklist of item states (present / expired / expiring_soon / missing) — never a verdict |
| `/compliance/audit-pack` | GET | Live-computed drivers, trucks, trailers, tasks, open exceptions + a preparation-aid disclaimer |

Expiring soon means within 30 days. Missing means no document row exists for a required kind — a missing flag carries no due date. Drivers: CDL (`drivers.cdl_number` / `cdl_expiry`) and medical certificate (`drivers.medical_cert_expiry`). Trucks: registration, insurance, annual inspection from recorded documents. Trailers: annual inspection from recorded documents. Permissions: `compliance:manage` (Owner + Safety), `compliance:view` (Owner, Dispatcher, Safety); the Office/AR Clerk holds neither key.

## 8. Operations intelligence (implemented v0.8.2)

Every number is a deterministic SQL computation over the tenant's own database rows — never model-generated, never estimated. A section with no rows reports zeros and empty lists.

| Endpoint | Method | Purpose |
|---|---|---|
| `/intelligence/daily-summary` | GET | Full summary for a day (`?date=`) or range (`?start=&end=`): loads, revenue, utilization, delayed loads, missing PODs, outstanding invoices, exceptions (v0.8.2) |
| `/intelligence/revenue` | GET | Delivered-load rates, issued invoices, received payments for the period |
| `/intelligence/utilization` | GET | Trucks assigned to a load overlapping the period / total trucks |
| `/intelligence/delayed-loads` | GET | Loads past delivery date, not yet delivered (`days_late` in whole days) |
| `/intelligence/missing-pod` | GET | Delivered / invoiced / paid loads with no `pod` document |
| `/intelligence/outstanding-invoices` | GET | AR aging report (v0.8.0 computation) |
| `/intelligence/exceptions-summary` | GET | Open exceptions by type and severity |
| `/intelligence/reports` | POST | Generate + store a snapshot (`kind`, `period_start`, `period_end`); regenerating the same kind + period replaces it |
| `/intelligence/reports` | GET | Stored snapshots, filter by `kind` |
| `/intelligence/reports/:id` | GET | One stored snapshot |

Delayed = past delivery date and status not delivered / invoiced / paid / cancelled; a load with no delivery date is never delayed. Utilization is assignment-based only (a truck with a load in the period counts as busy) — no miles, hours, or dwell time. Permissions: `intelligence:view` (Owner, Dispatcher, Office/AR Clerk, Safety), `intelligence:generate` (Owner + Office/AR Clerk).

## 9. Operations assistant (implemented v0.8.3)

Deterministic, not a free-form LLM: questions match an allowlisted intent catalog of 10 intents; answers are computed from the tenant's own database rows with parameterized queries. No model call, no API key. Every answer cites its source rows.

| Endpoint | Method | Purpose |
|---|---|---|
| `/assistant/ask` | POST | Ask a question (logged; returns intent, status `answered` / `unsupported` / `rejected`, answer, citations) |
| `/assistant/history` | GET | The tenant's question history, latest first |
| `/assistant/supported` | GET | The intent catalog with example questions |

Intents: `overdue_invoices`, `outstanding_balance`, `delayed_loads`, `missing_pod`, `load_status`, `revenue_summary`, `truck_utilization`, `driver_documents`, `exceptions_summary`, `invoice_status`. Each intent has a data permission gate (e.g. invoice questions need `invoices:view`); a caller without it gets `rejected` with the permission named, never data. Injection-looking input is refused as `unsupported` before parsing. Permission: `assistant:ask` (Owner, Dispatcher, Office/AR Clerk, Safety).

## 10. Agent coordination (implemented v0.8.4)

Shared workflow state with optimistic concurrency, agent handoffs, deduplicated tasks with atomic claims, exception routing, and workflow recovery. Recovery never rewrites history: it creates a new execution row linked to the failed one.

| Endpoint | Method | Purpose |
|---|---|---|
| `/coordination/state` | POST | Set a shared state value (with optional `expected_version`; stale version refused 409) |
| `/coordination/state` | GET | Read shared state (`subject_type`, `subject_id`, optional `state_key`) |
| `/coordination/handoffs` | POST | Create a handoff (must go to a different known agent) |
| `/coordination/handoffs` | GET | List handoffs, filter by `status` / `to_agent` / `from_agent` |
| `/coordination/handoffs/:id/accept` | POST | pending → accepted |
| `/coordination/handoffs/:id/complete` | POST | accepted → completed |
| `/coordination/handoffs/:id/fail` | POST | → failed |
| `/coordination/tasks` | POST | Create a task (dedupe: returns `{data, created}`; same key returns the existing task) |
| `/coordination/tasks` | GET | List tasks, filter by `status` / `agent` |
| `/coordination/tasks/:id/claim` | POST | Atomically claim a pending task (exactly one claimer wins) |
| `/coordination/tasks/:id/complete` | POST | claimed → completed |
| `/coordination/tasks/:id/fail` | POST | claimed → failed |
| `/coordination/exception-routes` | POST | Set (upsert) a route for an exception type (role or user, optional default) |
| `/coordination/exception-routes` | GET | List routes |
| `/coordination/exceptions/:id/route` | POST | Route an exception via its route (exact type, then default, then none) |
| `/coordination/workflow-executions` | GET | Execution history, latest first |
| `/coordination/workflow-executions/:id` | GET | One execution with its agent executions |
| `/coordination/workflow-executions/:id/recover` | POST | Recover a failed execution (new running row, linked via `recovered_from_id`) |

Permissions: `coordination:view` (Owner, Dispatcher, Office/AR Clerk, Safety), `coordination:manage` (Owner + Dispatcher).

## 11. Approvals (implemented v0.3.4; document previews in Phase 4, timed auto-escalation in Phase 3)

| Endpoint | Method | Purpose |
|---|---|---|
| `/approvals` | GET | List approvals, filter by `status` (pending first), `subject_type` |
| `/approvals/:id` | GET | One approval with the full pending payload, diffs, validation warnings, and source document |
| `/approvals/:id/decide` | POST | Approve, edit, or reject. Body: `{ "decision": "approved" \| "edited" \| "rejected", "edits": {...}, "note": "..." }` |
| `/approvals/history` | GET | Decision history with actor, timestamp, payload version, and edits |

Rules: an approval is for a specific payload version. Approving an edited draft approves the edited version, and the edits are stored. Rejecting an approval creates an exception for the workflow to handle. Approval decisions are immutable once recorded. Invoice approvals (`invoice_draft`, `invoice_submission`) do not support `edited` decisions — an edit stored on the approval would never reach the invoice, so the approver approves, rejects, or returns the draft for changes. Deciding any approval requires MFA step-up (`totp_enabled`). An enabled financial approval policy (`approval_policies`, v0.3.4) is enforced at decision time: its `required_role_id` must match the decider's role (403 otherwise); a missing or disabled policy means anyone with `approvals:decide` may decide (v0.6.6). Approving an `invoice_submission` executes the submission after the decision commits (QuickBooks sync, email, or recorded manual/factoring step); the outcome is returned as `submission_execution` on the decide response, and a failed execution is recorded on the submission for retry — approval is not delivery. Invoice preparation accuracy is measured end to end by `npm run measure:invoice-automation` (16 scenarios, 54 checks, 100.0% at v0.6.6 — see `docs/INVOICE_AUTOMATION_MEASUREMENTS.md`).

## 12. Exceptions (implemented v0.3.3; creation is by agents/system in Phase 3+)

| Endpoint | Method | Purpose |
|---|---|---|
| `/exceptions` | GET | List exceptions, filter by `status`, `type`, `severity`, `load_id` |
| `/exceptions/:id` | GET | One exception with detail and history |
| `/exceptions/:id/assign` | POST | Assign an exception to a user |
| `/exceptions/:id/resolve` | POST | Resolve with a resolution note (audited) |
| `/exceptions/:id/dismiss` | POST | Dismiss with a reason (audited; Owner only) |

## 13. Integrations (PLANNED)

| Endpoint | Method | Purpose |
|---|---|---|
| `/integrations` | GET | List integrations with connection status and health |
| `/integrations/:provider` | GET | One integration: status, configuration, sync history, last error |
| `/integrations/:provider/connect` | GET | Start the OAuth flow (redirects to the provider) |
| `/integrations/:provider/callback` | GET | OAuth callback (handled server-side; exchanges the code for tokens) |
| `/integrations/:provider/disconnect` | POST | Disconnect and revoke stored tokens |
| `/integrations/:provider/sync` | POST | Trigger a manual sync |
| `/integrations/:provider/health` | GET | Health check: last successful sync, error rate, token expiry |
| `/webhooks/:provider` | POST | Provider webhook receiver (signature-validated; see [INTEGRATION_GUIDE.md](INTEGRATION_GUIDE.md)) |

Providers in v1: `gmail`, `outlook`, `quickbooks`, `samsara`, `motive`, `webhook`. McLeod, DAT, and Truckstop are not v1 providers.

QuickBooks Online is implemented (v0.6.4) under `/v1/accounting/quickbooks`, not `/v1/integrations`: connection status, authorize, OAuth callback, disconnect, customer mappings, per-invoice sync + retry + status, and sync runs. No live QuickBooks account is connected; the adapter is stub-tested. See [ACCOUNTING_INTEGRATION.md](docs/ACCOUNTING_INTEGRATION.md).

## 14. Agents and workflows (agents implemented v0.3.2; workflows implemented v0.3.3)

| Endpoint | Method | Purpose |
|---|---|---|
| `/agents` | GET | List agents with enabled state, version, and per-tenant configuration |
| `/agents/:key` | GET | One agent: description, tools, approval gates, usage and cost |
| `/agents/:key` | PATCH | Enable, disable, or configure an agent (Owner only) |
| `/agents/:key/executions` | GET | Execution history for an agent |
| `/agent-executions/:id` | GET | One execution: steps, tool calls, LLM usage, cost, interrupts, result |
| `/workflows/:id/cancel` | POST | Cancel a running workflow execution |

Agent configuration covers: enabled/disabled, approval policy per action category, cost budget, model selection where offered. Disabling an agent stops new runs; in-flight runs finish or are cancelled by a human.

## 15. Activity, notifications, and analytics (activity and notifications implemented v0.3.5; analytics deferred — no provider configured)

| Endpoint | Method | Purpose |
|---|---|---|
| `/activity` | GET | Activity feed: agent actions, completed workflows, pending tasks, exceptions, human interventions, timestamps |
| `/audit-logs` | GET | Audit log, filter by `actor_id`, `action`, `subject_type`, `from`, `to` (Owner and Platform Admin only) |
| `/notifications` | GET | List notifications for the current user |
| `/notifications/:id/read` | POST | Mark a notification read |
| `/analytics/overview` | GET | Dashboard aggregates: active, completed, delayed loads; missing documents; pending approvals; invoice status; outstanding payments; agent activity; exceptions |
| `/analytics/loads` | GET | Load volume, completion, and delay aggregates |
| `/analytics/invoices` | GET | Invoice and payment aggregates, including aging |
| `/analytics/agents` | GET | Per-agent execution counts, success rate, cost |

Analytics endpoints return aggregates computed from real data. They never return fabricated or placeholder figures. An empty tenant returns zeros and empty series, stated as such.

## 16. Subscriptions and usage (PLANNED)

| Endpoint | Method | Purpose |
|---|---|---|
| `/subscriptions/me` | GET | Current plan, status, period, price |
| `/usage` | GET | Usage for the current period: agent executions, documents processed, LLM tokens, API requests, storage |
| `/usage/costs` | GET | Cost breakdown per agent and per workflow (Owner only) |

## 17. Webhooks out (PLANNED)

Tenants can register outbound webhook endpoints to receive events (`load.approved`, `invoice.submitted`, `payment.received`, `exception.created`, `approval.requested`). Outbound webhooks are signed with a per-tenant secret, retried with backoff, and delivered at most once per attempt with idempotency keys. This is a Phase 2 feature; it is listed here so the event names are stable from the start.

## 18. Versioning and deprecation

- The API is versioned in the URL (`/v1`). Backward-compatible additions (new fields, new endpoints) do not require a new version.
- Breaking changes require a new version and a migration note. The old version is supported for at least 90 days after the new version is announced, and the deprecation is communicated in the changelog and in a `Deprecation` response header.

## 19. Marketing (implemented v0.3.0)

| Endpoint | Method | Purpose |
|---|---|---|
| `/contact-requests` | POST | Public contact/demo form submission; stores the request, returns its id. No email is sent (no mail provider wired). |
| `/admin/contact-requests` | GET | Platform Admin only (`admin:tenants:view`): list requests newest first, filter by `status`; the read is audited. |
| `/admin/tenants` | GET | Platform Admin only: list tenants with user counts, open tickets, subscription. Every read is audited. |
| `/admin/tenants/:id` | GET | Platform Admin only: tenant detail with users, subscription, real usage aggregates, execution counts. |
| `/admin/tenants/:id` | PATCH | Platform Admin only: change `status` (active/suspended/cancelled) or `onboarding_status` (pending/in_progress/complete); audited. |
| `/admin/executions` | GET | Platform Admin only: executions across all tenants, failed first, filter by `status`. |
| `/admin/support-tickets` | GET | Platform Admin only: list tickets across tenants, filter by `status`/`organization_id`. |
| `/admin/support-tickets/:id` | GET | Platform Admin only: ticket with messages. |
| `/admin/support-tickets/:id/reply` | POST | Platform Admin only: reply as `platform_admin`; an open ticket moves to `waiting_customer`. |
| `/admin/support-tickets/:id` | PATCH | Platform Admin only: change `status`, `priority`, `assigned_to`. |
| `/admin/tenants/:id/notes` | GET, POST | Platform Admin only: internal notes on a tenant. |
| `/admin/notes/:id` | DELETE | Platform Admin only: delete an internal note. |
| `/support-tickets` | POST, GET | Any authenticated tenant user: create/list tickets for your own organization. |
| `/support-tickets/:id` | GET | Own organization only (cross-tenant 404). |
| `/support-tickets/:id/reply` | POST | Reply as `customer`; an in-progress ticket moves back to `open`. |

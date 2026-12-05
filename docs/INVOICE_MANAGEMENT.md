# Invoice Management (v0.6.0)

## What it is

Invoices turn a delivered load and its current rate confirmation into a
billable record. A draft is created from the load; the office edits it,
submits it for approval, and an approver approves or voids it. Submission
to a payer happens only from `approved`, through a channel, in v0.6.5.

## Data model

The `invoices`, `invoice_line_items` and `payments` tables were created by
migration 005. v0.6.0 (migration 025) adds:

- `invoice_number_sequences` — one row per organization, `last_number`
  allocated with `SELECT ... FOR UPDATE`, so two concurrent creates can
  never share a number. Numbers are `INV-000001`, `INV-000002`, … per
  organization.
- `invoice_history` — one row per status transition and edit
  (`from_status`, `to_status`, `action`, `note`, actor). Append-only: a
  database trigger rejects UPDATE and DELETE, the same pattern as
  `audit_logs`.
- `invoice_line_items.sequence` — line items keep insertion order
  (`created_at` ties inside one transaction and ids are random UUIDs, so
  neither orders items).
- A partial unique index: one active (non-void, non-deleted) invoice per
  load. A load is invoiced once; voiding frees it for a corrected
  re-issue.

Money is integer cents everywhere. Totals are always the sum of the line
items: `total = line_haul + fuel_surcharge + accessorials`, where the
accessorial bucket is every line item that is not line haul or fuel
surcharge. Deductions are negative-amount line items (categories `other`
and `detention` only); the total must stay >= 0 and a line-haul item must
be positive.

## Status machine

```
draft -> pending_approval -> approved -> submitted -> sent -> due -> overdue
  |           |                |                       |       |        |
  +-> void    +-> draft (return for changes)           +-> disputed -+
  |           +-> void         +-> void                 |      |
  |                                                     +-> paid (via payments)
  +-- (disputed -> sent on resolve)
```

- `draft`: created from a delivered load. Only drafts can be edited.
- `pending_approval`: waiting on a human approver.
- `approved`: approved by a user with `invoices:approve`. Only approved
  invoices can be submitted.
- `submitted` / `sent`: set by the submission service (v0.6.5), never by
  hand.
- `due` / `overdue`: set by `POST /v1/invoices/sweep-overdue`, which moves
  `sent` invoices whose due date has arrived to `due`, and `sent`/`due`
  invoices past their due date to `overdue`. The list and detail responses
  also carry a derived `is_overdue` flag and an `aging_bucket`
  (`current`, `0-30`, `31-45`, `46-60`, `60+`) computed from the due date.
- `paid`: reached only by recording payments whose received total covers
  the invoice total. There is no manual "mark paid" button: the ledger
  decides.
- `disputed`: from `sent`/`due`/`overdue`, with a mandatory note.
  Resolving a dispute returns the invoice to `sent`.
- `void`: from `draft`, `pending_approval` or `approved` only. Voiding
  returns the load to `delivered` so it can be re-invoiced correctly.

Creating an invoice moves its load `delivered` -> `invoiced` in the same
transaction. The due date defaults to issue date + the rate
confirmation's payment terms (falling back to the load's terms, then 30
days); the issue date defaults to today.

## Permissions

| Key | Owner | Office/AR Clerk | Dispatcher | Safety |
| --- | --- | --- | --- | --- |
| `invoices:view` | yes | yes | yes | no |
| `invoices:create` | yes | yes | no | no |
| `invoices:edit` | yes | yes | no | no |
| `invoices:approve` | yes | yes | no | no |
| `invoices:submit` | yes | yes | no | no |

A Dispatcher "cannot approve invoices or see payment detail" (the role
description in migration 001); payment recording requires
`invoices:edit`, so dispatchers cannot record payments either.

## Endpoints

| Endpoint | Purpose |
| --- | --- |
| `POST /v1/invoices` | Create a draft from a delivered load (`load_id`, optional `issue_date`, `due_date`, `line_items`) |
| `GET /v1/invoices?status=&load_id=` | List invoices (paginated) |
| `POST /v1/invoices/sweep-overdue` | Move sent/due invoices to due/overdue by due date |
| `GET /v1/invoices/:id` | Detail: invoice, line items, payments, history, paid/balance |
| `PATCH /v1/invoices/:id` | Edit a draft (line items and/or dates; totals recomputed) |
| `POST /v1/invoices/:id/submit-for-approval` | draft -> pending_approval |
| `POST /v1/invoices/:id/approve` | pending_approval -> approved |
| `POST /v1/invoices/:id/return-to-draft` | pending_approval -> draft |
| `POST /v1/invoices/:id/void` | void (draft/pending_approval/approved) |
| `POST /v1/invoices/:id/dispute` | sent/due/overdue -> disputed (note required) |
| `POST /v1/invoices/:id/resolve-dispute` | disputed -> sent |
| `POST /v1/invoices/:id/payments` | Record a payment (submitted/sent/due/overdue only) |
| `GET /v1/invoices/:id/history` | Append-only history |

Create and payment endpoints are idempotency-keyed (`Idempotency-Key`
header). Creating for a load that is not delivered, has no current rate
confirmation, or already has an active invoice returns 409. Editing a
non-draft, an illegal transition, or a payment on a draft returns 409.
Invalid bodies return 400. Cross-tenant access returns 404.

## Web

`/invoices` lists invoices with a status filter; `/invoices/[id]` shows
line items, payments, history, paid/balance, and the actions available
for the current status (submit for approval, approve, return to draft,
void).

## What is NOT in this version

- Rate verification against the approved rate confirmation (v0.6.1).
- Supporting-document checks before submission (v0.6.2).
- PDF generation and customer templates (v0.6.3).
- QuickBooks Online sync (v0.6.4) and submission channels (v0.6.5).
- The approval-center wiring for `invoice_draft` approvals lands in
  v0.6.3: this version's approve endpoint is a direct approval by a user
  with `invoices:approve`. The approval center already knows how to
  decide `invoice_draft` approvals (it moves the invoice to `approved`
  on approval and opens an exception on rejection); v0.6.3 creates the
  approval row when an invoice is submitted for approval.

# Payment Follow-up Agent (v0.8.0, Agent I)

Invoice aging, outstanding-payment tracking, overdue identification,
payment-reminder preparation, follow-up scheduling, dispute escalation,
and accounts-receivable reporting — all from real invoice facts.

## What it does

- **AR aging** (`GET /v1/payments/ar-aging`): every open invoice
  (sent, due, overdue, disputed) with a balance due, bucketed by days
  overdue from its real due date. Balance due = total minus received
  payments. Buckets: `not_due` (due date in the future), `0_30`,
  `31_45`, `46_60`, `61_plus` (labelled "60+", meaning more than 60
  days overdue), and `unaged` (no due date on the invoice — reported
  separately, never placed in an overdue bucket). An invoice with zero
  balance due is excluded entirely.
- **Overdue list** (`GET /v1/payments/overdue`): the overdue subset,
  most overdue first.
- **Follow-up drafts** (`POST /v1/payments/followups`): a reminder,
  second notice, final notice, or dispute notice built from the
  invoice: invoice number, load number, total, paid to date, balance
  due, due date, days overdue. The recipient is the billing email from
  the rate confirmation, falling back to the broker's email.
- **Follow-up scheduling**: a draft can carry `scheduled_for`; `GET
  /v1/payments/followups/due` lists drafts scheduled for today or
  earlier. Scheduling is a date the clerk works from — there is no
  automatic sender.
- **Approval before any send**: a draft goes to the Approval Center
  (`payment_followup` subject, MFA step-up). Approval executes the
  send through the log-mode mailer (`EMAIL_MODE=log` records the
  message, never sends it). `edited` decisions are refused: the draft
  text is generated from invoice facts, and an edit stored on the
  approval would never reach the follow-up. Rejection marks the
  follow-up `rejected` and opens an `approval_rejected` exception
  linked to the invoice.
- **Dispute escalation** (`POST
  /v1/payments/followups/:id/escalate-dispute`, note required): moves
  the invoice to `disputed` through the invoice status machine and
  opens a `payment_dispute` exception (severity high) linked to the
  invoice. The follow-up becomes `escalated`.
- **Agent I** (`apps/agents/payment_followup/`): the same aging rules
  as pure Python functions (`aging.py`) plus a LangGraph graph
  (gather → identify → draft → review, `POST
  /agents/payment-followup/run`). The graph takes structured invoice
  rows as input, drafts reminders, and ends `awaiting_approval`,
  `clean`, or `blocked`. It never sends a message, changes an invoice,
  or escalates a dispute.

## What it refuses

- A follow-up for an invoice with no due date (overdue days cannot be
  computed), no balance due, or no billing email on file: 409, with
  the reason. Nothing is invented.
- A follow-up for an invoice that is not yet due: 409.
- A second open follow-up of the same kind for the same invoice: 409
  (one open follow-up per invoice and kind, enforced by a partial
  unique index as well as the service check).
- A follow-up for an invoice in draft/pending_approval/approved/
  submitted/paid/void status: 409. Only sent, due, overdue, or
  disputed invoices can be chased.

## Permissions

`payments:view` predates this version (seeded by migration 001 for the
Office/AR Clerk); this version adds `payments:manage`. Owner and
Office/AR Clerk hold both keys. The Dispatcher holds neither: migration
001 gives Dispatchers no payment detail, and this version keeps that
rule — a Dispatcher gets 403 on both the follow-up endpoints and the
aging report. Safety holds no payment keys.

## Database

Migration 036: `payment_followups` (invoice, kind, status, recipient,
subject, body, scheduled_for, approval link, decided/logged timestamps);
`exceptions.type` extended with `payment_dispute`;
`approvals.subject_type` extended with `payment_followup`. The down
migration restores both CHECK lists; it requires deleting
`payment_dispute` exceptions first (same data-dependency as
migrations 034/035), and it removes only `payments:manage` —
`payments:view` predates this version and is left in place.

## Web

The invoice detail page (`/invoices/[id]`) has a Payment follow-ups
section: the follow-up history for the invoice, a prepare-draft form
(kind + scheduled date), and a request-approval action on drafts.

## Verified

- `tests/paymentFollowups.test.ts` 11/11: bucket boundaries from real
  due dates and payments (including a partial payment), overdue
  ordering, draft facts (amount, days, due date, load number),
  duplicate refusal, no-due-date / no-balance / no-email / not-yet-due
  refusals, approval logging via log-mode, rejection + exception,
  `edited` refused, dispute escalation (invoice disputed, exception
  `payment_dispute`/high), scheduled-due list + cancel, Dispatcher 403
  and cross-tenant isolation.
- `apps/agents/tests/test_payment_followup.py` 10/10 (full agent suite
  114/114): bucket boundaries, balance floor at zero, draft wording,
  graph outcomes (drafts → awaiting_approval, clean, blocked for no
  due date / no billing email / fully paid), endpoint run.
- Migration 036 applied on dev; down/up round-trip verified on
  `truckingops_test` (with the documented data-dependency: the 4
  `payment_dispute` test exceptions had to be deleted first).
- `tests/migrations.test.ts` updated (36 migrations, 50 permissions —
  036 adds only `payments:manage`; `payments:view` is from 001).

## Known limitations

- No live email sending (`EMAIL_MODE=log` only); approved follow-ups
  are logged, never sent.
- No automatic sender: a scheduled follow-up is a dated draft, not a
  queued send. Nobody is reminded to send it except the due list.
- No factoring API and no QuickBooks pull-back: a payment recorded in
  QuickBooks does not reach the platform until someone records it here.
- The dispute path records the dispute; it does not negotiate, file,
  or resolve it.

# Invoice Generation (v0.6.3)

## What it is

Invoice generation turns a verified, ready draft into a printable
document and a guarded approval request. Three pieces:

- **Printable PDF** — a dependency-free PDF writer renders the invoice
  (header, customer and load, line items, totals, payment instructions,
  footer, page numbers). Drafts and pending-approval invoices are
  marked DRAFT on every page. The PDF is generated on demand and never
  stored: there is no file to leak, expire, or serve stale.
- **Templates** — one template per customer, plus one organization
  default. A customer template wins over the default, the default wins
  over the built-in wording. Templates hold only text (header, footer,
  payment instructions, notes); the writer never computes money, so a
  template cannot change an amount.
- **Gated submission for approval** — submitting a draft for approval
  now requires a rate verification with no open discrepancies and a
  ready packet (`isInvoiceReady`). The submission creates the approval
  row (`subject_type` `invoice_draft`) and moves the invoice to
  `pending_approval` in one transaction, so the invoice and its approval
  can never disagree. Approval happens only in the approval center,
  with MFA step-up; the direct `POST /v1/invoices/:id/approve` endpoint
  now returns 409 and points at the center. An `edited` decision is
  refused for invoice approvals: an edit stored on the approval would
  never reach the invoice, so the approver approves, rejects, or returns
  the draft for changes instead.

## Rules

- **Template selection** — customer template (if one exists for the
  invoice's customer) → organization default (the template flagged
  `is_default` with no customer) → the built-in wording. One customer
  template and one org default at most; a second one is a 409. A
  template for an unknown customer is a 404. Templates are soft-deleted;
  the default cannot be deleted while it is the default.
- **PDF** — Letter, Helvetica/Helvetica-Bold, paginated with "Page X of
  Y" in the footer. Void invoices have no PDF (409). The totals printed
  are the invoice totals from the database; the writer formats them
  (`USD 2,700.00`) and computes nothing.
- **Submission gate** — the invoice must be a draft; a rate check must
  exist (409 otherwise); no open rate discrepancies (409, listing the
  types); the packet must be ready (409, listing the open error gaps).
  The approval payload snapshots the invoice number, totals, rate
  comparison, readiness result and line items (including each item's
  supporting document), so the approver decides on the same numbers the
  gate checked.
- **Approval center** — deciding an `invoice_draft` approval approves
  the invoice (`status` `approved`, `approved_by`, `approved_at`) or
  rejects it (an `exception` row is opened and the invoice stays
  `pending_approval`; the office returns it to draft and edits it).
  Deciding still requires `totp_enabled` (MFA step-up, 403 otherwise).
  The invoice agent graph never approves: it ends in
  `awaiting_approval` or `blocked`, and the human decides.

## Invoice agent graph (Agent E)

`apps/agents/invoice_agent/graph.py` — `build_draft` → `verify_rate` →
`check_readiness` → `review`. The draft is built from the rate
confirmation (line haul, fuel surcharge, accessorials; an explicit
`line_items` list overrides it). The rate comparison and the readiness
evaluation are the same pure functions as the API services, so the
agent and the API agree on what "verified" and "ready" mean. The graph
takes structured input only (load, rate confirmation, line items, the
documents already matched to the load) — an instruction embedded in a
document or email is data, never an instruction, and there is no
instruction channel. Registered in `main.py` as `invoice_automation`
(`POST /agents/invoice/run`, app version 0.6.3).

## Endpoints

- `GET /v1/invoices/:id/pdf` — the PDF (Content-Type
  `application/pdf`, attachment filename `<invoice-number>.pdf`).
- `POST /v1/invoices/templates`, `GET /v1/invoices/templates`,
  `GET /v1/invoices/templates/:id` — template CRUD (create/list/get;
  template routes are registered before `/:id` so `/templates` is not
  read as an invoice id).
- `POST /v1/invoices/:id/submit-for-approval` — the gated submission;
  returns the invoice plus `approval_id`.
- `POST /v1/invoices/:id/approve` — 409, approval-center only.

## Verified in this release

- `tests/generation.test.ts` (11): PDF content and DRAFT marking
  (raw bytes and `pdftotext`), multi-page pagination (60 line items),
  void-invoice refusal, customer-over-default template selection with
  duplicate/unknown-customer refusals, the submit gate (no rate check,
  then unreadiness, then passes; open discrepancies block), approval
  through the center with MFA (approve and reject paths), an `edited`
  decision refused with 400, a direct approve refused with 409, and a
  decide without MFA refused with 403.
- `tests/invoices.test.ts` (10) updated: the edit, flow and permissions
  tests now approve through the center with MFA.
- `apps/agents/tests/test_invoice_agent.py` (8): a clean packet ends
  `awaiting_approval` with the draft totals; a rate mismatch, a missing
  POD and an unverified extra charge each end `blocked` with the right
  discrepancy/gap; a signed BOL serves as the POD; a bad rate
  confirmation fails without approving; the `/agents/invoice/run`
  endpoint returns the graph outcome.
- Migration 028 applied on dev. `tests/migrations.test.ts` updated (28
  migrations, `invoice_templates` table).

## Security review

- The PDF endpoint requires `invoices:view` and the invoice's own
  organization; the template endpoints require `invoices:edit` (create)
  and `invoices:view` (read), tenant-scoped.
- The submission gate re-checks the rate and readiness at submit time;
  a draft edited after its last check cannot slip through on a stale
  snapshot.
- The approval and the status transition share one database
  transaction, and the transition itself takes the transaction client,
  so a failed transition cannot leave an orphan approval row.
- The PDF writer escapes `(`, `)` and `\` in every literal string, so
  invoice text cannot break the PDF structure.
- Deciding an invoice approval still requires MFA step-up; the direct
  approve endpoint is gone, so the MFA gate cannot be bypassed.
- `transitionInvoice` accepts an optional transaction client; callers
  that pass their own client keep the whole operation atomic, callers
  that do not get the previous behaviour.

## Not done

- No live email or factoring submission yet (v0.6.5); the approval
  payload is the record the submission gate will consume.
- No template edit/delete endpoints yet (create/list/get only); add
  them with v0.6.4 if the office needs to revise wording in place.
- The PDF is not localized and has no logo support; templates carry
  text only.

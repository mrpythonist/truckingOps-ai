# Invoice Submission (v0.6.5)

Objective: approved invoices leave the platform only through
authorized, tested channels, with the submission tracked and its
external reference recorded.

## The flow

1. **Request** — `POST /v1/invoices/:id/submissions` (permission
   `invoices:submit`). The invoice must be `approved`. The request
   validates the channel, creates the submission (`pending`) and its
   approval-center row (`invoice_submission`) in one transaction.
   A second live submission through the same channel is refused
   (409) until the first reaches a terminal state.
2. **Approve** — a human decides the `invoice_submission` approval
   in the approval center with MFA step-up. `edited` decisions are
   refused (400): an edit stored on the approval would never reach
   the invoice. A rejection marks the submission `rejected` and opens
   an `approval_rejected` exception; the invoice stays approved.
3. **Execute** — after the decision commits, the approval center
   runs the submission. Approval is not delivery: the real outcome
   is recorded on the submission (`submitted` / `failed`) and
   returned as `submission_execution` on the decide response. A
   failed submission keeps its attempt history and can be retried
   (`POST .../retry`) without a new approval.
4. **Confirm** — the office confirms the broker/factor actually
   received the invoice with `POST /v1/invoices/:id/mark-sent`
   (submitted → sent). This is a human confirmation, not an
   automatic claim. Marking sent also accepts any live submission
   for the invoice.

## Channels

| Channel      | What execution does                                                                    | Invoice after execution                                 | External reference                               |
| ------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------ |
| `quickbooks` | Syncs via the v0.6.4 adapter (customer mapping auto-created; duplicate-safe)           | `submitted`, `submitted_via=quickbooks`                 | QuickBooks invoice Id                            |
| `email`      | Sends the invoice summary to the billing email (rate confirmation → broker → customer) | `submitted`, `submitted_via=email`                      | — (none; email has no id)                        |
| `factoring`  | Records the reference; the office did the outside step                                 | `submitted`, `submitted_via=factoring`, `factor_id` set | Required at request (factor confirmation number) |
| `manual`     | Records the reference for a submission done outside the platform                       | `submitted`, `submitted_via=manual`                     | Required at request                              |

## Honesty rules

- **Email with `EMAIL_MODE=log` is logged, never sent.** The
  invoice still moves to `submitted` (handed to the email channel),
  but the submission is the truth about delivery: transport `log`,
  attempt detail `delivery: logged-not-sent`, no external reference.
  Until the office confirms receipt with mark-sent, the invoice is
  submitted, not sent. The mailer has no attachment support yet, so
  the email carries the invoice summary, not the PDF — the PDF is
  available on the invoice detail page.
- **A failed execution never moves the invoice.** The invoice stays
  `approved` and the submission is `failed` with its error; retry
  re-attempts the same submission (attempt count increments).
- **Cancelling** a pending submission also closes its approval row
  as rejected, so the center never decides a submission that no
  longer exists.

## Endpoints

| Method | Path                                                | Permission        |
| ------ | --------------------------------------------------- | ----------------- |
| POST   | `/v1/invoices/:id/submissions`                      | `invoices:submit` |
| GET    | `/v1/invoices/:id/submissions`                      | `invoices:view`   |
| GET    | `/v1/invoices/:id/submissions/:submissionId`        | `invoices:view`   |
| POST   | `/v1/invoices/:id/submissions/:submissionId/retry`  | `invoices:submit` |
| POST   | `/v1/invoices/:id/submissions/:submissionId/cancel` | `invoices:submit` |
| POST   | `/v1/invoices/:id/mark-sent`                        | `invoices:submit` |

## Tables (migration 030)

- `invoice_submissions`: one row per submission; one live submission
  per (invoice, channel) enforced by a partial unique index.
- `invoice_submission_attempts`: append-only attempt log
  (attempt number, outcome, detail, error).

## What is NOT built

- No live email sending (`EMAIL_MODE=log` only; SMTP is not wired —
  see `docs/TECHNICAL_RESEARCH.md` / Phase 1 notes).
- No factoring API: factoring is a recorded manual channel, never a
  silent substitution for broker submission.
- No pull-back of QuickBooks payment status (see
  `docs/ACCOUNTING_INTEGRATION.md`).

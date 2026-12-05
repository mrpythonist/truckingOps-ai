# Phase 5 Checklist — Invoice Automation & Financial Workflows (v0.6.0–v0.6.6)

Objective: convert completed loads and verified paperwork into
invoice-ready operations.
Exit criteria: the platform can prepare accurate invoice drafts from
verified load and document information and submit them only through
authorized, tested channels.

## v0.6.0 Invoice Management — COMPLETE 2026-12-05

- [x] Invoice data model (invoices/line items/payments from migration 005; numbering sequences + append-only history in migration 025).
- [x] Invoice creation (draft from a delivered load + current rate confirmation; one active invoice per load).
- [x] Invoice editing (draft only; line items and dates; totals recomputed).
- [x] Invoice status tracking (draft → pending_approval → approved → submitted → sent → due/overdue → paid; disputed; void; overdue sweep).
- [x] Invoice numbering (per-organization sequence, INV-000001, allocated with SELECT ... FOR UPDATE).
- [x] Customer and broker association (from the load).
- [x] Invoice history (append-only table + trigger; every transition and edit recorded).

Verified: `tests/invoices.test.ts` 10/10; migration 025 applied on dev;
`tests/migrations.test.ts` updated (25 migrations, 45 permissions, new
tables). See CHANGELOG [0.6.0] and `docs/INVOICE_MANAGEMENT.md`. Not
done: approval-center wiring for invoice drafts (v0.6.3); submission
channels (v0.6.5); paid is reached only via recorded payments.

## v0.6.1 Rate Verification — COMPLETE 2026-12-05

- [x] Match invoice with approved rate confirmation (deterministic comparison vs the current rate confirmation).
- [x] Validate agreed freight rate (line haul / fuel / accessorial sums, error on mismatch).
- [x] Validate additional charges (extra charges need a matched supporting document; rate con covers accessorials up to its agreed total).
- [x] Validate deductions (negative items need a matched supporting document; a proven deduction explains a lower total).
- [x] Detect discrepancies (six types; error vs warning; expected vs actual cents).
- [x] Generate discrepancy reports (latest check + history endpoints; resolve/dismiss with notes).

Verified: `tests/rateVerification.test.ts` 7/7; Python mirror
`apps/agents/tests/test_invoice_rate_check.py` 7/7; migration 026
applied on dev. See CHANGELOG [0.6.1] and `docs/RATE_VERIFICATION.md`.
Not done: the approval/submission gates that consume open discrepancies
(v0.6.2/v0.6.3).

## v0.6.2 Supporting Document Validation — COMPLETE 2026-12-05

- [x] Check POD availability (matched POD, or signed BOL serving as POD).
- [x] Check BOL availability where required.
- [x] Check supporting receipts (every accessorial charge beyond rate-con coverage needs a matched document).
- [x] Validate document-to-load matching (only matched, non-deleted documents count).
- [x] Identify missing supporting information (no billing target = error; no billing email = warning).
- [x] Prevent incomplete invoice submission (readiness snapshots + `isInvoiceReady` for the v0.6.3/v0.6.5 gates).

Verified: `tests/readiness.test.ts` 7/7; Python mirror
`apps/agents/tests/test_invoice_readiness.py` 9/9; migration 027
applied on dev. See CHANGELOG [0.6.2] and
`docs/SUPPORTING_DOCUMENT_VALIDATION.md`. Not done: the approval and
submission gates that consume `isInvoiceReady` (v0.6.3, v0.6.5).

## v0.6.3 Invoice Generation — COMPLETE 2026-12-05

- [x] Generate PDF invoices (dependency-free writer; Letter, paginated, DRAFT marking; on demand, never stored).
- [x] Use customizable templates (one per customer + one org default; customer > default > built-in).
- [x] Approval gate: submit-for-approval requires a rate check with no open discrepancies and a ready packet; creates the approval-center row in the same transaction.
- [x] Invoice agent graph (Agent E): build draft → verify rate → check readiness → review; ends awaiting_approval or blocked, never approves.
- [x] Approval-center-only approval (direct approve is 409; `edited` decisions refused; MFA step-up required).

Verified: `tests/generation.test.ts` 11/11; Python mirror
`apps/agents/tests/test_invoice_agent.py` 8/8; migration 028
applied on dev. See CHANGELOG [0.6.3] and
`docs/INVOICE_GENERATION.md`. Not done: template edit/delete
endpoints (create/list/get only); no submission channels yet
(v0.6.5).

## v0.6.4 Accounting Integration — NOT STARTED

## v0.6.5 Invoice Submission — NOT STARTED

## v0.6.6 Invoice Automation Testing — NOT STARTED

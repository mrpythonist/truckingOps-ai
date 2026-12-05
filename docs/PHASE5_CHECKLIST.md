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

## v0.6.1 Rate Verification — NOT STARTED

## v0.6.2 Supporting Document Validation — NOT STARTED

## v0.6.3 Invoice Generation — NOT STARTED

## v0.6.4 Accounting Integration — NOT STARTED

## v0.6.5 Invoice Submission — NOT STARTED

## v0.6.6 Invoice Automation Testing — NOT STARTED

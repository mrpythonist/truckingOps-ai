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

## v0.6.4 Accounting Integration — COMPLETE 2026-12-05

- [x] Research QuickBooks Online API (Intuit OAuth 2.0 guide read live 2026-12-04, see docs/TECHNICAL_RESEARCH.md §1; production-app review status still unverified).
- [x] Implement accounting adapter (`services/qboAdapter.ts`: OAuth + customer/invoice API, env-overridable URLs for stub testing).
- [x] OAuth authorization (authorize URL, root-mounted callback with signed state, encrypted token storage, disconnect deletes tokens).
- [x] Customer mapping (broker-first bill-to party; reuse by display name; mapping table + endpoints).
- [x] Invoice synchronization (approved invoices only; external id recorded; sync does not change invoice status).
- [x] Synchronization history (sync runs + per-invoice sync rows, list/get endpoints).
- [x] Error recovery (refresh before expiry, 401 refresh-and-retry once, failed runs retriable; only auth failures mark the connection `error`).
- [x] Duplicate submission prevention (unique sync row per invoice per connection; synced invoice returns its existing external id without a second QuickBooks call).

Verified: `tests/accounting.test.ts` 11/11 against a stub QuickBooks server; migration 029 applied on dev. See CHANGELOG [0.6.4] and `docs/ACCOUNTING_INTEGRATION.md`. Not done: no live QuickBooks account (Aqib-only credentials); no pull sync; submission channels that consume the sync (v0.6.5).

## v0.6.5 Invoice Submission — COMPLETE 2026-12-05

- [x] Support approved submission channels (QuickBooks, broker email, factoring, manual).
- [x] Submit invoices through supported integrations (QuickBooks sync on approval; email summary via the mailer; factoring/manual record the outside reference).
- [x] Track submission status (pending → executing → submitted/failed; retry; cancel; mark-sent → accepted).
- [x] Record external references (QuickBooks invoice Id; factor/manual reference; email has none — recorded as such).
- [x] Handle submission failures (failed status + error + attempt log; invoice stays approved; retry without a new approval).
- [x] Support manual submission workflows (manual channel with a required external reference; factoring channel with factor name + reference).

Verified: `tests/submission.test.ts` 14/14; migration 030 applied on dev. See CHANGELOG [0.6.5] and `docs/INVOICE_SUBMISSION.md`. Not done: no live email sending (EMAIL_MODE=log only); no factoring API; no QuickBooks pull-back.

## v0.6.6 Invoice Automation Testing — COMPLETE 2026-12-05

- [x] Test incorrect rates (battery: wrong line haul blocks, correction unblocks; measurement scenarios: wrong line haul, extra charge with/without receipt, deduction with/without proof).
- [x] Test missing POD (battery + measurement: blocked, then ready once matched; signed BOL as POD; missing BOL; missing billing email is a warning only).
- [x] Test duplicate invoices (battery + measurement: second create 409; void → re-create under a new number).
- [x] Test accounting synchronization (battery + measurement: exactly one QuickBooks invoice; re-sync is a duplicate).
- [x] Test failed submissions (battery + measurement: provider 500 at approval → failed, invoice stays approved; retry succeeds).
- [x] Test financial approval policies (battery + measurement: policy requiring Office/AR Clerk refuses the Owner 403, admits the clerk 200; disabled policy ignored). **Gap found and fixed:** policies were stored but never enforced at decision time until this version.
- [x] Measure invoice preparation accuracy (16 scenarios, 54 checks, **100.0%** — see `docs/INVOICE_AUTOMATION_MEASUREMENTS.md` and `docs/invoice-automation-measurements.json`).

Verified: `tests/invoiceAutomation.test.ts` 6/6; measurement script 54/54 (100.0%); no migration in this version. Two real bugs found and fixed by the battery (stale readiness gaps and stale rate discrepancies blocking invoices forever — see CHANGELOG [0.6.6]). See `docs/INVOICE_AUTOMATION_TESTING.md`.

**Phase 5 is COMPLETE and VERIFIED locally 2026-12-05 (v0.6.0–v0.6.6), NOT pushed — push gate.** Exit criteria met locally: the platform prepares accurate invoice drafts from verified load and document information and submits them only through authorized, tested channels (QuickBooks, email, factoring, manual), each behind human approval with MFA step-up. Remaining: live QuickBooks account, live email sending, factoring API, QuickBooks pull-back, pilot measurement on real paperwork — all Aqib-only or future work.

# Invoice Automation Testing (v0.6.6)

Objective: prove the Phase 5 invoice pipeline behaves correctly on
the cases that matter — wrong rates, missing paperwork, duplicates,
accounting sync, failed submissions, and financial approval
policies — and measure how accurately it prepares invoices.

## Test battery

`apps/api/tests/invoiceAutomation.test.ts` (6 tests, all pass).
Each scenario drives the whole pipeline through the real API
(load → draft → rate check → readiness → approval → submission)
and asserts the gate that must hold:

| Checklist item                   | Scenario                         | What is asserted                                                                                                                                     |
| -------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Test incorrect rates             | Wrong line haul ($10 high)       | Rate check `mismatch` with `line_haul_mismatch`; submit-for-approval 409; correcting the draft and re-checking gives `match` and the submit succeeds |
| Test missing POD                 | BOL only, no POD                 | Readiness `blocked` with `missing_pod`; submit 409; matching a POD makes the packet `ready` and the submit succeeds                                  |
| Test duplicate invoices          | Two invoices, one load           | Second create 409; voiding the first returns the load to `delivered`; re-create succeeds under a new number                                          |
| Test accounting synchronization  | Approved invoice → QuickBooks    | Exactly one QuickBooks invoice is created; a re-sync through the accounting endpoint returns `duplicate: true` and creates nothing                   |
| Test failed submissions          | Stub QuickBooks 500 at approval  | Execution `failed`, invoice stays `approved`, attempt recorded; retry succeeds and the invoice is `submitted`                                        |
| Test financial approval policies | Policy requiring Office/AR Clerk | Owner with MFA gets 403; the clerk with MFA gets 200 and the submission executes; disabling the policy lets the Owner decide                         |

## Bugs found by the battery

Two real bugs, both in the v0.6.2/v0.6.1 gate logic, both fixed in
this version:

1. **Stale readiness gaps blocked invoices forever
   (`services/invoiceReadiness.ts`, `isInvoiceReady`).** The
   function counted open error gaps across _all_ readiness runs.
   A first run that found a missing POD left an open gap; a later
   clean run said `ready`, but the gate still refused submission.
   Fixed: only gaps from the current (`is_current`) run count.
   The same scoping was applied to the gap list in the
   submit-for-approval error message.
2. **Stale rate discrepancies blocked invoices forever
   (`services/invoiceRateVerification.ts`,
   `hasOpenRateDiscrepancies`).** Same flaw: open discrepancies
   from superseded checks counted. A mismatch run followed by a
   corrected draft and a `match` re-check still blocked approval.
   Fixed: only discrepancies from the current check count, and the
   submit gate's message query is scoped the same way.

In both cases the old findings stay in history, open, as the
record of what that run found — a re-run supersedes them for gate
purposes but never rewrites them. The fix is covered by the
battery's incorrect-rates and missing-POD scenarios (which failed
before the fix and pass after it) and by the measurement script's
`readiness-recheck-supersedes` scenario.

## Policy enforcement (also new in this version)

Approval policies (`approval_policies`) existed since v0.3.4 as
CRUD, but the decide path never read them — a stored policy had no
effect. The decide handler now enforces an enabled policy's
`required_role_id` (403 when the decider lacks the role). A missing
or disabled policy means anyone with `approvals:decide` (and MFA)
may decide, as before. See `docs/INVOICE_AUTOMATION_MEASUREMENTS.md`
for the measured policy scenario.

Known limitation: the policy table carries no
requester-must-differ-from-decider rule, so self-approval (the
requester deciding their own submission) is still allowed. That is
a product decision, not an engineering shortcut — see
PROJECT_STATUS.md risks.

## Measurement

`apps/api/scripts/measure-invoice-automation.ts` runs 16 synthetic
scenarios and scores every stage: **54/54 checks correct
(100.0%)**. See `docs/INVOICE_AUTOMATION_MEASUREMENTS.md` and
`docs/invoice-automation-measurements.json`. The fixtures are
synthetic and well-formed; accuracy on real broker paperwork is
unknown until a pilot measures it.

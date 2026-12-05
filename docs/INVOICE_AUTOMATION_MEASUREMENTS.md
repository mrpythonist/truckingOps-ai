# Invoice Automation Measurements (v0.6.6)

Measured 2026-12-05 by `npm run measure:invoice-automation`
(`apps/api/scripts/measure-invoice-automation.ts`). Machine-readable
results: `docs/invoice-automation-measurements.json`.

## Result

**54/54 checks correct (100.0%)** across 16 synthetic scenarios
run through the real API (test database, stub QuickBooks server,
`EMAIL_MODE=log`). Every scenario is synthetic test data; no real
customer invoice was used.

| Scenario                       | Checks |
| ------------------------------ | ------ |
| correct-full-packet            | 4/4    |
| wrong-line-haul-then-corrected | 5/5    |
| extra-detention-no-receipt     | 3/3    |
| extra-detention-with-receipt   | 3/3    |
| deduction-no-proof             | 3/3    |
| deduction-with-proof           | 3/3    |
| missing-pod-then-added         | 5/5    |
| missing-bol                    | 3/3    |
| signed-bol-as-pod              | 2/2    |
| missing-billing-email          | 2/2    |
| duplicate-invoice              | 4/4    |
| qbo-sync-duplicate-safe        | 4/4    |
| qbo-failure-retry              | 4/4    |
| manual-submission              | 3/3    |
| financial-approval-policy      | 3/3    |
| readiness-recheck-supersedes   | 3/3    |

## What is measured

- **Draft totals:** the invoice total is the sum of its line items
  in every scenario (correct packet: 270000 cents).
- **Rate verdicts:** wrong line haul / fuel / accessorials are
  flagged as `mismatch` with the exact discrepancy types
  (`line_haul_mismatch`, `total_mismatch`, `extra_charge_unverified`,
  `deduction_unverified`); a proven deduction explains the lower
  total and the check is `match`; a proven extra charge removes the
  evidence warning but the money still differs, so the check stays
  `mismatch` until the discrepancies are resolved with notes.
- **Readiness verdicts:** missing POD / missing BOL block
  (`blocked` with the exact gap type); a signed BOL serves as the
  POD; a missing billing email is a warning only and does not block.
- **The submit gate:** a draft with a mismatch or a blocked packet
  is refused (409); correcting the draft and re-verifying opens the
  gate.
- **Duplicates:** a second active invoice for a load is refused
  (409); voiding the first lets the load be re-invoiced under a new
  number.
- **Accounting sync:** one QuickBooks invoice per platform invoice;
  a re-sync returns the existing external id without a second
  QuickBooks call.
- **Failed submissions:** a provider failure at approval time is
  recorded (`failed`, invoice stays approved) and the retry succeeds.
- **Financial approval policies:** a policy requiring the Office/AR
  Clerk role refuses the Owner (403) and admits the clerk (200).

## What is NOT measured

- **Real-world accuracy.** The fixtures are synthetic and
  well-formed (clean rate confirmations, matched documents). Real
  broker paperwork is messier: the accuracy on live data is unknown
  until a pilot measures it.
- **Live providers.** QuickBooks runs against a stub; email is
  logged, never sent; no factoring API exists.
- **LLM cost.** The invoice pipeline is deterministic (no LLM
  calls); cost is $0 by construction.

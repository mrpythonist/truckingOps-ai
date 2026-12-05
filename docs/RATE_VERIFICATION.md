# Rate Verification (v0.6.1)

## What it is

Every invoice is compared deterministically against the load's current
rate confirmation before it can move toward submission. The comparison
is integer-cents arithmetic — no rounding, no judgement calls — and the
result is a snapshot: re-running supersedes the previous check but never
rewrites it.

## Rules

For an invoice with line items and the load's current rate confirmation:

- **Line haul, fuel surcharge, accessorial sums must equal the rate
  confirmation.** A difference is a `*_mismatch` discrepancy with
  severity `error`, carrying `expected_cents` and `actual_cents`.
- **The invoice total must equal the rate-confirmation total plus any
  *verified* deductions.** A proven deduction legitimately lowers what
  the customer owes; an unproven one does not explain a difference. A
  remaining difference is a `total_mismatch` (`error`).
- **Extra charges need proof.** A positive accessorial item is verified
  when it has a supporting document matched to the load, or when the
  running accessorial total including it stays within the rate
  confirmation's agreed accessorial total — the rate confirmation itself
  covers accessorials up to that amount. Only the excess needs proof.
  An unverified extra charge is an `extra_charge_unverified` discrepancy
  (`warning`).
- **Deductions need proof.** A negative line item is verified only by a
  supporting document matched to the load; the rate confirmation never
  covers a deduction. An unverified deduction is a
  `deduction_unverified` discrepancy (`warning`).

The money fact and the evidence fact are separate: an item can be
unproven even when the totals happen to match, and a proven item can
still leave a money mismatch. Both are reported.

## Data model

Migration 026:

- `invoice_rate_checks` — one row per verification run: invoice, rate
  confirmation id + version, `status` (`match`/`mismatch`), the full
  `comparison` JSONB, checker, `is_current`. Only the latest run per
  invoice is current.
- `invoice_rate_discrepancies` — one row per mismatch found: `type`
  (six types above), `severity`, `status` (`open`/`resolved`/
  `dismissed`), `field`, `expected_cents`, `actual_cents`, `detail`
  JSONB, `resolution_note`, resolver, timestamps.

## Endpoints

| Endpoint | Purpose |
| --- | --- |
| `POST /v1/invoices/:id/rate-check` | Run verification against the current rate confirmation |
| `GET /v1/invoices/:id/rate-check` | Latest check and its discrepancies |
| `GET /v1/invoices/:id/rate-checks` | Verification history (superseded checks included) |
| `POST /v1/invoices/:id/rate-discrepancies/:discrepancyId/resolve` | Resolve an open discrepancy with a mandatory note |
| `POST /v1/invoices/:id/rate-discrepancies/:discrepancyId/dismiss` | Dismiss an open discrepancy with a mandatory note |

Running a check and deciding discrepancies require `invoices:edit`;
reading them requires `invoices:view`. Verification returns 409 when
the load has no current rate confirmation (for example after it was
superseded or withdrawn). Resolving or dismissing an already-decided
discrepancy returns 409; an empty note returns 400.

## How it gates the invoice

Verification itself does not change the invoice status. Open rate
discrepancies block the later steps: v0.6.2's readiness gate and
v0.6.3's approval gate refuse to proceed while any are open
(`hasOpenRateDiscrepancies`). A discrepancy is cleared by resolving or
dismissing it with a note — or by fixing the invoice and re-verifying,
which produces a fresh check.

## Python mirror

`apps/agents/invoice_agent/rate_check.py` implements the same comparison
as a pure function (`compare_invoice_to_rate`), tested in
`apps/agents/tests/test_invoice_rate_check.py` with the same scenarios
as the API tests. The invoice agent graph that runs these checks lands
in v0.6.3.

## What is NOT in this version

- Supporting-document validation (POD/BOL/receipt availability) is
  v0.6.2; this version only checks whether a line item's supporting
  document is matched to the load, not whether the required documents
  exist at all.
- The approval/submission gates that consume `hasOpenRateDiscrepancies`
  land in v0.6.2/v0.6.3.
- A rate confirmation revised after invoicing is compared as the new
  current version; the invoice is not auto-updated — a human decides
  (edit the draft, or resolve the discrepancy with a note).

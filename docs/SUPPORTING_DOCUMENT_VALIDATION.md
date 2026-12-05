# Supporting Document Validation (v0.6.2)

## What it is

Before an invoice moves toward approval and submission, the platform
checks the packet is complete. The check reuses the Phase 4 paperwork
rules (including a signed BOL serving as the POD) and the v0.6.1 rate
comparison (for which charges need proof), so the three versions agree
on what "complete" means.

## Rules

For an invoice, a readiness run checks:

- **POD availability** — a document of type `pod` matched to the load,
  or a matched `bol` whose latest classification carries the `pod`
  secondary type (a signed BOL doubles as the POD). Missing: gap
  `missing_pod` (`error`).
- **BOL availability** — a document of type `bol` matched to the load.
  Missing: gap `missing_bol` (`error`).
- **Supporting receipts** — every claimed accessorial charge beyond
  what the rate confirmation covers needs a supporting document matched
  to the load. The excess is taken from the v0.6.1 comparison, so the
  same coverage rule applies. Each unproven charge is a gap
  `missing_receipt` (`error`). Receipts can only be evaluated once a
  rate check exists; without one, the rate gap below covers it.
- **Rate verification** — a rate check must exist, and it must be a
  `match`, or a `mismatch` whose discrepancies are all resolved or
  dismissed. Otherwise: gap `rate_unverified` (`error`).
- **Missing supporting information** — the invoice needs a broker or a
  customer to bill (`missing_information`, `error` when neither exists).
  A missing billing email on the rate confirmation is a
  `missing_information` gap with severity `warning`: email submission
  will need one, but it does not block the packet.

Error gaps block submission; warnings do not. The run status is `ready`
when no error gap exists, `blocked` otherwise.

## Data model

Migration 027:

- `invoice_readiness` — one row per run: invoice, `status`
  (`ready`/`blocked`), the full `checks` JSONB (pod/bol/receipts/rate/
  billing results), checker, `is_current`. Only the latest run per
  invoice is current.
- `invoice_readiness_gaps` — one row per gap: `type` (five types
  above), `severity`, `status` (`open`/`resolved`/`dismissed`),
  `detail` JSONB, `resolution_note`, resolver, timestamps.

## Endpoints

| Endpoint | Purpose |
| --- | --- |
| `POST /v1/invoices/:id/readiness` | Run the readiness check |
| `GET /v1/invoices/:id/readiness` | Latest run and its gaps |
| `GET /v1/invoices/:id/readiness-checks` | Readiness history |
| `POST /v1/invoices/:id/readiness-gaps/:gapId/resolve` | Resolve an open gap with a mandatory note |
| `POST /v1/invoices/:id/readiness-gaps/:gapId/dismiss` | Dismiss an open gap with a mandatory note |

Running a check and deciding gaps require `invoices:edit`; reading
them requires `invoices:view`.

## How it gates the invoice

The check itself does not change the invoice status. The gates that
consume it land in v0.6.3 (approval: the invoice must be ready before
it can be submitted for approval) and v0.6.5 (submission: the invoice
must be ready before any channel accepts it). Both use
`isInvoiceReady`: the latest run is current, says `ready`, and no
error gap is still open. A gap is cleared by resolving/dismissing it
with a note — which does not rewrite the run that produced it — or by
fixing the packet (attach the missing document, run the rate check)
and re-running the check.

## Python mirror

`apps/agents/invoice_agent/readiness.py` implements the same
evaluation as a pure function (`evaluate_readiness`), tested in
`apps/agents/tests/test_invoice_readiness.py`. The invoice agent graph
that runs these checks lands in v0.6.3.

## Web

The invoice detail page shows the rate verification (status,
comparison, open discrepancies, Verify rate button) and the readiness
result (status, POD/BOL/rate summary, open gaps, Check readiness
button).

## What is NOT in this version

- The approval and submission gates that consume `isInvoiceReady`
  (v0.6.3, v0.6.5).
- Document content validation beyond matching: whether a matched POD
  is signed is decided by the Phase 4 classifier/extractor, not
  re-checked here.

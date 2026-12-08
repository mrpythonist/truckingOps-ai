# First Paid Pilot (v1.0.1)

**Status: PLAYBOOK AND TOOLING ONLY — no pilot exists.** No carrier
has been identified, contacted, demoed, or signed. The prospect
database and the measurement tables are real and empty; the pilot
itself is Aqib-only work (identify, contact, demo, sign). Nothing in
this document invents a customer, a price paid, or a result.

## What a paid pilot is

One carrier, one defined scope (load-to-invoice automation for their
real loads), a real price paid by the carrier, and baseline metrics
recorded **before** the pilot starts so the result can be measured
against them. A free trial is not a paid pilot. A demo is not a pilot.
A pilot without a baseline is a demo with a longer name.

## Steps, in order

1. **Identify qualified carriers** — from the ICP
   (`docs/IDEAL_CUSTOMER_PROFILE.md`). Record each one as a prospect
   (`POST /v1/admin/commercial/prospects`) with company, contact,
   role, fleet size (stated or estimated), and source. No prospect is
   recorded from a guessed email or a scraped list.
2. **Contact owners and operations managers** — the email sequence in
   `docs/CUSTOMER_ACQUISITION.md`, sent by Aqib from his own mailbox.
   Record every contact as a prospect interaction.
3. **Conduct product demonstrations** — the demo process in
   `docs/CUSTOMER_ACQUISITION.md`. Real carrier documents when they
   share them; clearly-labelled synthetic fixtures when they do not.
4. **Offer a paid pilot** — price set from interview data, not from
   `PRICING_MODEL.md` alone (see below). Scope, duration, success
   criteria, and baseline metrics agreed in writing before the start.
5. **Sign the first paying customer** — the pilot agreement is signed,
   the subscription is created on the platform (mock Stripe until
   live keys exist — see the warning below), and the prospect moves to
   `pilot_signed`.
6. **Configure customer integrations** — Gmail or Outlook, QuickBooks
   Online, Samsara or Motive (read-only). Live Gmail needs the CASA
   assessment complete; live QuickBooks needs the production review.
   Both are GO conditions (`launch_conditions`).
7. **Activate approved workflows** — the load-to-invoice workflow for
   the pilot scope, with human approval at both draft gates. Nothing
   is activated that the customer has not approved.
8. **Measure baseline and actual results** — see below.
9. **Collect customer feedback** — through the feedback endpoint
   (`POST /v1/feedback`) and a closing conversation. Record it; the
   pilot report is written from the feedback plus the measurements.

## Pricing the pilot

The pilot price is set from interview data (see `PRICING_MODEL.md`
§6.3): what the carrier said the problem is worth, tested against
the $199 / $499 / $999 hypotheses. Until interviews exist, there is
no pilot price to quote — do not quote a tier price as the pilot
price. The onboarding fee (hypothesis, amount unset) is set from
interview question 19 and is not charged until the pilot proves the
onboarding steps.

**Billing warning:** the platform billing adapter is mock-only
(`STRIPE_MODE` fails startup on any other value). A pilot customer
pays by an arrangement Aqib makes outside the platform (invoice,
bank transfer, or another method he chooses) until live Stripe keys
exist. Record the payment on the platform invoice as a manual payment
(`recordPayment`) with the real reference — never record a payment
that did not happen.

## Baseline metrics (record before the pilot starts)

Recorded with `POST /v1/admin/commercial/organizations/:organizationId/pilot-measurements` with
`kind: "baseline"`, `source` naming where the number came from
(`customer_statement` or `measured`). The metric keys:

| Metric key | Unit | What it is |
| --- | --- | --- |
| `loads_per_month` | loads | Loads the carrier runs per month. |
| `invoice_cycle_days` | days | Average days from POD signature to invoice sent, today. |
| `dso_days` | days | Days sales outstanding, today. |
| `invoice_rejection_rate_pct` | percent | Share of invoices rejected or sent back, today. |
| `supervision_minutes_per_load` | minutes | Human minutes per load on invoicing work, today. |
| `loads_invoiced_same_day_pct` | percent | Share of loads invoiced the same day as the POD, today. |

## Actual metrics (recorded during and after the pilot)

Same keys with `kind: "actual"`, `source: "measured"` (from the
platform's own records where possible — loads, invoices, approvals —
or `customer_statement` where the carrier reports it). The comparison
that matters:

| Question | Baseline vs actual |
| --- | --- |
| Did invoicing get faster? | `invoice_cycle_days` baseline vs actual. |
| Did rejections fall? | `invoice_rejection_rate_pct` baseline vs actual. |
| Did it save time? | `supervision_minutes_per_load` baseline vs actual, and `time_saved_minutes_per_load` (computed, never guessed). |
| Did cash arrive sooner? | `dso_days` baseline vs actual. |

`time_saved_minutes_per_load` is recorded only when both a baseline
and an actual supervision figure exist. Until then the customer
health endpoint reports it as not measured — it is never estimated
from the pilot's marketing copy.

## Pilot acceptance

The pilot is a success when the agreed success criteria (written
before the start) are met on measured data, and the customer says so
in the closing conversation. The pilot report records: baseline
metrics, actual metrics, what improved, what did not, what broke,
and the customer's own words (with permission). A pilot that proves
the product does not save time is a successful pilot with a negative
result — report it that way and reprice or redesign from it.

## Traceability

| Checklist item (v1.0.1) | Status | Evidence |
| --- | --- | --- |
| Identify qualified trucking carriers | BLOCKED (Aqib-only) | ICP + prospect table ready, 0 prospects |
| Build prospect database | DONE | `prospects` + `prospect_interactions`, migration 049 |
| Contact owners and operations managers | BLOCKED (Aqib-only) | Sequences in `docs/CUSTOMER_ACQUISITION.md` |
| Conduct product demonstrations | BLOCKED (Aqib-only) | Demo process in `docs/CUSTOMER_ACQUISITION.md` |
| Offer paid pilot engagements | BLOCKED (Aqib-only) | Pricing rule in this document |
| Sign first paying customer | BLOCKED (Aqib-only) | No customer yet |
| Configure customer integrations | BLOCKED (Aqib-only) | Needs a signed customer + CASA / QBO review |
| Activate approved workflows | BLOCKED (Aqib-only) | Needs a signed customer |
| Measure baseline operational performance | READY | `pilot_measurements`, migration 050 |
| Measure actual results | READY | Same table, `kind: actual` |
| Collect customer feedback | READY | `POST /v1/feedback`, `docs/CUSTOMER_SUCCESS.md` |

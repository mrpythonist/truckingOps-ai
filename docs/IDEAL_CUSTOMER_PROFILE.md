# Ideal Customer Profile (v1.0.4)

**Status: HYPOTHESIS — not validated.** This profile is drawn from the
Phase 0 research in `RESEARCH.md` and the product definition in
`PRODUCT_REQUIREMENTS.md`. No carrier has been interviewed (0 interviews,
v0.1.1–v0.1.2 BLOCKED), no pilot customer exists, and no part of this
profile has been confirmed by a real buyer. Treat every line below as
something to test in the first interviews and the paid pilot, not as a
fact about the market. Update this document when interview evidence
contradicts it; do not keep selling against a profile the evidence
has already broken.

## The customer

- **Segment:** US trucking carrier with **10 to 50 trucks**.
- **Buyer / first persona:** the **back-office / operations manager** — in
  practice often the owner plus one dispatcher and one A/R billing or
  admin clerk. This person approves the draft load and the draft invoice,
  chases missing PODs, owns the factoring handoff, and checks the aging
  report weekly.
- **What success looks like for them:** same-day invoicing after the POD
  lands, zero rejections for missing or mismatched documents, and AR days
  visible per load.

## The pain (from research, not yet confirmed in interviews)

- **Delayed billing:** billing 5 to 10 days after delivery pushes accounts
  receivable by exactly that long, because terms run from the invoice
  date. A 7-day average delay on $200k per month is about $46k in limbo.
  The same-day rule — the invoice goes out the day the POD lands — is
  the value the product must prove.
- **Invoice rejection:** wrong rate or manual entry error, a PO number on
  the BOL that does not match the rate confirmation, a delivery address
  on the POD that does not match the load record, a missing or unsigned
  POD, a missing page, a low-resolution scan, or an invoice sent before
  POD verification. Every rejection delays payment by 30 or more days
  (vendor claim), or 1 to 5 extra days plus investigation and fix time.
- **No AR process:** small carriers send invoices then wait; overdue
  invoices are noticed only when cash is tight; disputes then stretch
  to 60 or more days. The cited fix is a weekly aging review
  (0–30, 31–45, 46–60, 60+ days).
- **Factoring cost:** 2 to 5% off the receivable (commonly 2 to 4%),
  advance within 24 hours. Faster invoicing shortens the factoring
  window and the reserve holdback period.

## Who is NOT the customer (for now)

- **Owner-operator (1 to 5 trucks):** dispatcher, driver, and bookkeeper
  in the same hour; feels the pain but has the least budget, the least
  inbox volume to automate, and buys $25 to $99 per month tools. A
  secondary, land-and-expand persona — not the Phase 0 buyer.
- **Pure dispatcher:** owns drivers, loads, HOS, and broker updates —
  not invoicing, settlements, or AR. Not the buyer, though a dispatcher
  is a user of the tracking and communication agents.
- **Carriers over 50 trucks:** likely already on a full TMS with
  McLeod-style integrations. Enterprise tier exists for them, but they
  are not the Phase 10 target.

## Qualification checklist (use before offering a pilot)

A prospect qualifies for a paid pilot conversation when all of these
are true, and the evidence is recorded on the prospect record
(`GET /v1/admin/commercial/prospects`):

1. Fleet size is 10 to 50 trucks (stated by the carrier, or estimated
   from a public source and marked as an estimate).
2. The contact is the owner or the back-office / operations manager —
   the person who approves invoices, not only a dispatcher.
3. Loads are invoiced after delivery with a POD (rate confirmation →
   BOL → POD → invoice), not prepaid or settled another way.
4. They use Gmail or Outlook for rate confirmations and broker email,
   and QuickBooks Online (or a named alternative) for accounting —
   the two integrations the pilot configures.
5. They can name the pain in their own words: how many days from POD
   to invoice today, and how often invoices are rejected or paid late.

Disqualifiers: no POD-based invoicing; fewer than 10 trucks and no
growth plan; unwilling to share baseline numbers (loads per month,
invoice cycle days) — the pilot cannot measure value without a
baseline, and a pilot without a baseline is a demo, not a pilot.

## What to test in the first interviews

1. Is the 5–10 day POD-to-invoice delay real for them, and what is
   their actual number?
2. What share of invoices is rejected, and what does a rejection cost
   them in days and dollars?
3. Which tier would they buy at $199 / $499 / $999, and what would
   have to be true for them to pay more? (See `PRICING_MODEL.md` §6.)
4. Who else approves a purchase, and what does their approval need?

## Traceability

| Checklist item (v1.0.4) | Status | Evidence |
| --- | --- | --- |
| Create ideal customer profile | DONE (hypothesis) | This document, from `RESEARCH.md` §1 |
| Validate the profile with interviews | BLOCKED | v0.1.1–v0.1.2, 0 interviews |
| Use the profile to qualify prospects | READY | Prospect stages + qualification fields in `docs/FIRST_PAID_PILOT.md` |

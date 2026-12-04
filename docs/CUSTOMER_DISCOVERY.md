# Customer Discovery (v0.1.1)

**Version:** 0.1.1. **Date:** 2026-12-04. **Status: PARTIAL — BLOCKED on customer interviews.**

This document is the independent-work deliverable for checklist version v0.1.1
(Customer Discovery). It defines the ideal customer profile, the interview
programme, and the current-workflow picture from Phase 0 research. It does
**not** contain customer validation: no interviews have been conducted, no
carrier has been contacted, and no willingness-to-pay figure, objection, or
pilot commitment exists yet. Those items are Aqib-only work and are recorded
as BLOCKED in section 8.

## 1. Ideal customer profile

### Primary customer (the buyer)

A US-based for-hire trucking carrier operating approximately **10 to 50
trucks**, with a back office that already does load-to-invoice work by hand
or in a basic TMS and feels the cost of it every week.

- **Company shape:** privately owned, interstate authority (USDOT + MC),
  running broker freight and/or direct shipper freight, invoicing brokers
  on Net 30 terms (or through a factor). Fleet large enough that one person
  cannot hold the whole billing queue in their head, small enough that there
  is no dedicated IT team and no appetite for a TMS rip-and-replace.
- **Buying roles:** the owner (signs and pays) and the back-office /
  operations manager (uses the product daily, approves drafts, owns the
  billing queue). In practice at this size the owner often is the operations
  manager, with one dispatcher and one accounts-receivable / billing clerk.
- **Pain that must be present:** invoices go out days after delivery because
  PODs sit in cabs or inboxes; invoices get rejected for missing or
  mismatched documents; accessorials (detention, lumper, layover) are missed
  or disputed; nobody can say, per load, where the money is.
- **Systems already in place:** Gmail or Outlook for broker email,
  QuickBooks Online (or a comparable accounting tool) for invoicing, and a
  telematics provider (Samsara or Motive) for tracking. The product must sit
  on these, not replace them.
- **Disqualifiers (not a Phase 0 customer):** owner-operators with 1 to 5
  trucks (real pain, least budget, least inbox volume — land-and-expand
  later, not the first buyer); carriers over 50 trucks with an in-house TMS
  team (different sales motion, custom integration expectations); carriers
  that need McLeod, DAT, or Truckstop integration on day one (partnership
  gated — see [TECHNICAL_RESEARCH.md](TECHNICAL_RESEARCH.md)); carriers
  that want autonomous dispatch or load booking (out of scope for v1).

### Secondary persona (land-and-expand, not the Phase 0 buyer)

Owner-operator, 1 to 5 trucks, who is dispatcher, driver, and bookkeeper in
the same hour. Feels the pain directly but buys $25 to $99 per month tools
and has too little inbox volume for the managed-service model to pay. Revisit
after the 10-to-50-truck segment is validated.

### Roles inside the customer (who to talk to)

| Role | What they own | What they care about | Interview priority |
|---|---|---|---|
| Owner | P&L, cash flow, factoring, final sign-off | Getting paid faster, fewer rejected invoices, cost per load | 1 (buyer) |
| Back-office / operations manager | Billing queue, POD chasing, approvals, AR aging | Same-day invoicing after POD, zero rejections, AR visibility per load | 1 (user + approver) |
| Dispatcher | Drivers, loads, broker updates | Not invoicing; cares that load records are right and drivers are not chased for paperwork twice | 2 (workflow context) |
| A/R billing clerk | Invoice creation, submission, follow-up | Fewer rejections, less re-keying, clear exception list | 1 (daily user) |
| Safety / compliance | DQF, inspections, insurance | Document expiry flags only; never a compliance verdict | 3 (later phase) |

## 2. Segment hypothesis (10 to 50 trucks)

**The 10-to-50-truck segment is a hypothesis, not a proven segment.** It is
the segment Phase 0 research points to: large enough to have a real billing
queue and a budget above $25-to-$99 tools, small enough to lack an IT team
and to buy a managed service rather than a platform. It has not been tested
against a single real carrier.

What would confirm it: at least 5 of 10 interviewed carriers in the segment
confirm the pain (delayed billing, rejected invoices, missed accessorials),
confirm they would pay for the managed service at the tested price points,
and at least 1 agrees to a paid pilot.

What would falsify it: interviewed carriers in the segment say the billing
queue is not painful (for example they already run a TMS that handles it),
or say the price is above what the problem is worth, or the real buyers turn
out to be a different size band. If falsified, the segment definition in this
document is revised before any Phase 1 build decision that depends on it.

## 3. Target list approach (no carriers contacted yet)

No carrier has been identified by name, contacted, or committed. The
recruitment approach for Aqib is:

1. **Warm network first:** former colleagues, dispatch and brokerage
   contacts, and introductions from the trucking community. Warm
   introductions convert far better than cold outreach for a 30-minute
   interview about back-office pain.
2. **Public directories:** FMCSA carrier registry (public record) filtered
   to 10-to-50-truck interstate carriers; state trucking association member
   lists; American Trucking Associations (ATA) and OOIDA community channels.
3. **LinkedIn:** owners and operations managers at carriers in the size
   band, approached with a plain interview request (no sales pitch, no
   product demo in the first contact).
4. **Screening:** before an interview, confirm fleet size (10–50 trucks),
   that the interviewee owns or runs billing, and that they use email for
   rate confirmations. Record the screener outcome for every contact, pass
   or fail, so the sample is honest.

Target for v0.1.1 completion: **10 interviews** with distinct carriers in
the segment. That number is a programme target, not a result. Current count:
**0**.

## 4. Customer interview questions

Protocol: 30 minutes, one interviewer, notes plus recording only with
explicit consent. Start with the screener, then workflow, then pain, then
money, then pilot. Do not pitch the product, do not lead the witness, do not
quote prices before the willingness-to-pay questions. Record verbatim quotes
where possible and the interviewee's role and fleet size with every answer.

### Screener (2 minutes)

1. How many trucks do you operate, and are you interstate or intrastate?
2. Who in your company owns invoicing and chasing PODs — you, or someone
   else? (If someone else, ask to speak to them instead.)
3. Do brokers send you rate confirmations by email? Which email do you use
   — Gmail, Outlook, or something else?

### Current workflow (8 minutes)

4. Walk me through what happens after a broker sends a rate confirmation.
   Who touches it, in what order, until the invoice is paid?
5. Where does the signed POD usually come from, and how long does it
   typically take to reach the person who invoices?
6. How do you build an invoice today — what system, what documents, how
   long does one invoice take?
7. How do you know an invoice is ready to send? What makes you hold one
   back?
8. What happens when an invoice is rejected? Who finds out, how, and what
   does fixing it involve?

### Pain and cost (8 minutes)

9. What is the most annoying, repetitive part of this process? How often
   does it happen per week?
10. How many hours a week does your team spend on load entry, POD chasing,
    invoicing, and AR follow-up combined? (Best estimate is fine.)
11. How often are invoices rejected or paid late because of a document
    problem? What does one rejection cost you in time and in delayed cash?
12. Do you ever miss accessorials — detention, lumper, layover — because
    the proof was not attached or not found? How often, roughly?
13. What have you already tried to fix this (TMS, factoring, a VA, a
    spreadsheet)? What worked, what did not, and why?

### Tools and integrations (4 minutes)

14. What software do you use today for dispatch, accounting, and tracking?
    (TMS name, QuickBooks or other, Samsara/Motive or other.)
15. Would you connect your email and accounting to a service that reads
    rate confirmations and prepares draft invoices for your approval — or
    does that raise a concern? What concern, exactly?
16. Who would need to approve a draft load and a draft invoice in your
    company, and how quickly could they realistically do it?

### Money (5 minutes)

17. What do you currently spend per month on the tools and people that do
    this work? (Tools, factoring fees, admin time — approximate is fine.)
18. If a service took the load-to-invoice paperwork off your team's plate
    and you only had to approve drafts, what would that be worth per month?
    (Van Westendorp follow-up: at what price would it be so cheap you would
    doubt it works? At what price would it be too expensive to consider?)
19. Would you pay a one-time onboarding fee to have your email, accounting,
    and tracking connected and your approval rules set up? What would feel
    fair?

### Objections and pilot (3 minutes)

20. What would stop you from trying this? (Cost, trust, data access,
    accuracy, change for the team — in their words.)
21. If we offered a paid pilot — your real loads, your real documents, you
    approve every draft — what would you need to see in the first 30 days
    to keep paying?

## 5. Repetitive administrative tasks (from Phase 0 research)

The tasks below come from the Phase 0 research report
([RESEARCH.md](../RESEARCH.md), section 1). They are secondary-source
descriptions of the workflow, not observations from interviewed carriers.
They are the tasks the interviews must confirm, correct, or reject.

- Re-keying a rate confirmation into a load record (about 8 minutes
  manually per load, per vendor claim; about 15 seconds with a TMS).
- Chasing the signed POD/BOL from the driver, broker, or inbox (adds 2 to 4
  days before billing can start, per secondary sources).
- Building the billing packet (invoice plus signed POD/BOL plus rate
  confirmation plus accessorial proof) and checking every field matches.
- Rebuilding and resubmitting rejected invoices (1 to 5 extra days plus 15
  to 30 minutes investigation and 10 to 20 minutes to fix, per vendor
  claim); rejections commonly caused by wrong rate, mismatched PO or
  address, missing or unsigned POD, missing page, or poor scan.
- Hunting accessorial proof (lumper receipts, detention approval, scale
  tickets) and deciding whether a charge is billable.
- Tracking invoice status and chasing overdue invoices with no formal AR
  process (invoices noticed as overdue only when cash is tight).
- Reconciling factoring remittance (Notice of Assignment, factor name and
  address on the invoice) with broker payment terms.

## 6. Current employee workflows (from Phase 0 research)

The back office splits into three functions with distinct permissions:

- **Dispatch:** driver and customer updates, load assignment, broker
  communication. Owns drivers and loads, not invoicing.
- **Admin / invoicing:** load entry, document collection, invoice creation,
  submission, AR follow-up. This is the product's user.
- **Compliance / safety:** driver qualification files, inspections,
  registration, insurance. Administrative tracking only; the product flags,
  humans decide.

Document chain: rate confirmation locks the terms; BOL records what was
picked up; POD proves delivery; invoice plus the complete packet releases
payment. Payment terms: broker Net 30 from receipt of a clean invoice plus
signed POD is the default; quick-pay 1 to 3% for 1 to 3 business days;
factoring 2 to 5% with advance in 24 hours. Full detail in
[RESEARCH.md](../RESEARCH.md).

## 7. Existing software and integrations (from Phase 0 research)

What carriers in the segment already use, per the Phase 0 competitor and
integration research (secondary sources, September to November 2026, not
live-verified). The interviews must confirm which of these the actual
targets run.

- **TMS / back office:** Alvys, Rose Rocket, Tai TMS, AscendTMS,
  Datatruck, TruckingOffice, Truckbase, TruckLogics, ITS Dispatch,
  Truxello, Blacktop Pilot, Hemut Command, Port TMS, FreightVero, Ten4,
  Keelway. The closest low-end analogues to the TruckingOps wedge are
  Datatruck and Truxello (rate-confirmation parsing, Gmail/Outlook invoice
  flow, QuickBooks sync, Samsara/Motive).
- **Email:** Gmail and Microsoft Outlook dominate broker communication.
- **Accounting:** QuickBooks Online is the standard for this segment.
- **Telematics / ELD:** Samsara and Motive are the common providers.
- **Load boards (brokers, not carriers):** DAT and Truckstop — relevant
  only as later integrations, partnership/contract gated.
- **AI / agentic competitors:** mostly broker-focused and quote-priced
  (Vooma, Augment, HappyRobot, Drumkit, CloneOps.ai, Parade, FleetWorks,
  Optimal Dynamics, Numeo). No competitor found publishes a transparent
  per-load or per-truck price for exactly "email rate confirmation to draft
  load to human approval to POD to draft invoice to approval to submit" as a
  standalone service for 10-to-50-truck carriers. That gap is the wedge,
  and it is a hypothesis until customers confirm it.

## 8. Willingness to pay — BLOCKED

**No willingness-to-pay estimate exists.** Estimating it requires interview
data (questions 17–19 above) and the pricing hypotheses in
[PRICING_MODEL.md](../PRICING_MODEL.md) are untested price points, not
findings.

Method to be used once interviews run: Van Westendorp price-sensitivity
questions (too cheap / bargain / expensive / too expensive) across the 10
interviews, plus the direct "what would it be worth per month" answer,
recorded per interviewee with role and fleet size. The estimate is only
written when at least 5 interviews have answered the money questions. Until
then, any figure quoted is a hypothesis from [PRICING_MODEL.md](../PRICING_MODEL.md),
not a finding.

## 9. Customer objections — anticipated only (hypotheses)

These are anticipated objections, written so the interviews can confirm or
refute them. None has been voiced by a real customer.

| Anticipated objection | Why it may arise | Response to test in interviews |
|---|---|---|
| "An AI will get the rate wrong and I will eat the difference." | Rate errors cost real money; a wrong invoice is worse than a slow one. | Approval gate on every draft; deterministic rate comparison; field-level confidence and source spans shown. |
| "I do not want a third party reading my email." | Email contains rates, broker relationships, and pricing. | Least-privilege scopes, per-tenant tokens, no data retention beyond the load packet, audit log. Gmail CASA path disclosed up front. |
| "My TMS already does this." | Some TMS products parse rate confirmations. | Standalone wedge: no rip-and-replace, works on email + QuickBooks, priced below a full TMS. Only true if their TMS does not already do it — ask. |
| "It is too expensive for what it saves." | Admin time is cheap in the owner's head until measured. | Measure their actual hours first (question 10); price against measured time, not claimed time. |
| "My team will not change how they work." | A new approval step feels like extra work. | Approval replaces re-keying and chasing; measure net time, not gross steps. |
| "What happens when it makes a mistake on a live load?" | A wrong draft that ships is a real liability. | Nothing ships without human approval; exceptions route to a human; every action is traceable and reversible at the draft stage. |

## 10. Customer validation report — template (0 interviews)

The validation report is created when interviews exist. Its current state:

| Field | Value |
|---|---|
| Interviews conducted | 0 |
| Carriers contacted | 0 |
| Interviews in the 10–50 truck segment | 0 |
| Pain confirmed (delayed billing / rejections / missed accessorials) | Not measured |
| Willingness to pay | Not measured |
| Objections recorded from real customers | None |
| Paid pilot commitments | 0 |
| Report status | NOT STARTED — awaiting interviews |

Report format when data exists (one row per interview, plus a summary):
interviewee role, fleet size, current tools, hours/week on load-to-invoice
admin, rejection frequency, missed accessorials, current monthly spend,
Van Westendorp answers, objections in their words, pilot interest
(yes/no/conditions). Verbatim quotes are recorded with consent; no
interviewee is named in any external document without their permission.

## 11. Checklist traceability (v0.1.1)

| Checklist item | Status | Evidence |
|---|---|---|
| Define ideal customer profile | DONE | Section 1 of this document |
| Treat 10–50 trucks as an initial hypothesis, not a proven segment | DONE | Section 2 of this document |
| Identify owners and operations managers | DONE | Section 1 roles table; section 3 recruitment approach |
| Create customer interview questions | DONE | Section 4 (21 questions + protocol) |
| Identify actual repetitive administrative tasks | PARTIAL | Section 5, from research; "actual" confirmation needs interviews |
| Research current employee workflows | DONE | Section 6, from research; to be confirmed in interviews |
| Identify existing software and integrations | DONE | Section 7, from research; to be confirmed in interviews |
| Estimate customer willingness to pay | BLOCKED | Section 8 — needs interview data; method defined |
| Document customer objections | BLOCKED | Section 9 — anticipated only; real objections need interviews |
| Create a customer validation report | BLOCKED | Section 10 — template only; 0 interviews |

**Version status: PARTIAL.** The independent items are complete. The three
interview-dependent items are BLOCKED on Aqib-only work (recruiting and
conducting the interviews). This version must not be marked COMPLETE until
at least the 10-interview target is met and the validation report holds real
data.

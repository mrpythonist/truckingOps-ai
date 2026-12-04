# Product Requirements Document — TruckingOps AI

**Version:** 0.1.3 (Product Definition). **Date:** 2026-12-04. **Status: COMPLETE as a definition document.**

This is the product requirements document for TruckingOps AI. It defines
what the product is, who it is for, what the MVP does, and what it
deliberately does not do. It is a definition, not a validation: the customer
problem, segment, and pricing in it are hypotheses from Phase 0 research
until interviews and a paid pilot confirm them (see
[docs/CUSTOMER_DISCOVERY.md](docs/CUSTOMER_DISCOVERY.md) and
[docs/PROBLEM_VALIDATION.md](docs/PROBLEM_VALIDATION.md)). Where this
document and [PROJECT_STATUS.md](PROJECT_STATUS.md) disagree, the status
document wins.

## 1. Product positioning

**TruckingOps AI is a managed AI workforce for US trucking carriers: it
does the load-to-invoice back-office work, and a human approves every
sensitive step.**

Positioning statement: for the back office of a 10-to-50-truck US carrier
drowning in rate confirmations, PODs, and rejected invoices, TruckingOps AI
is the managed service that turns broker email into approved draft loads and
approved draft invoices, because it sits on the email, accounting, and
telematics the carrier already uses and never ships anything without human
approval — unlike a TMS, which demands a rip-and-replace, and unlike a
chatbot, which does no real work.

What it is not: not a TMS, not a load board, not a GPS platform, not an
accounting system, not a generic chatbot, not a simple AI wrapper, and not a
self-serve dashboard the customer has to learn to operate. The product is
completed operational work, measured and traceable.

## 2. Problem

The back office of a small carrier re-keys every rate confirmation, chases
every POD, rebuilds every rejected invoice, and misses accessorials — by
hand, in email and spreadsheets. The money is released by a complete,
matching packet (rate confirmation, BOL, POD, invoice), and every day the
packet is incomplete is a day added to the payment clock. The research
figures behind this are vendor and secondary claims, recorded in
[RESEARCH.md](RESEARCH.md) and ranked in
[docs/PROBLEM_VALIDATION.md](docs/PROBLEM_VALIDATION.md); they are
directional until a pilot measures them.

## 3. Users and personas

| Persona                                    | Role                                                                         | Needs from the product                                                                                   |
| ------------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Back-office / operations manager (primary) | Owns the billing queue, approves drafts, chases PODs, checks AR aging weekly | Same-day invoicing after POD; zero rejections for missing/mismatched documents; AR days visible per load |
| Owner (buyer)                              | Signs, pays, owns cash flow and factoring                                    | Faster payment, fewer rejections, cost per load visible                                                  |
| A/R billing clerk (daily user)             | Creates and submits invoices, follows up overdue                             | Less re-keying, a clear exception list, one place to see what is missing                                 |
| Dispatcher (secondary)                     | Drivers, loads, broker updates                                               | Load records that are right; not chased twice for the same paperwork                                     |
| Safety / compliance (later)                | DQF, inspections, insurance                                                  | Expiry flags with evidence; never a compliance verdict                                                   |

Owner-operators (1–5 trucks) are a secondary, land-and-expand persona, not
the first buyer. Pure dispatchers do not own invoicing and are not buyers.

## 4. Managed GaaS delivery model

TruckingOps AI is delivered as a **managed service**, not as software the
customer configures alone:

- **We configure per customer:** email and accounting connections, approval
  rules (who approves what), broker and factoring submission targets, and
  document templates, during onboarding.
- **Agents execute, humans approve:** agents do the extraction, matching,
  drafting, and chasing preparation; a named human approves every draft
  load, draft invoice, submission, and external message.
- **We supervise:** internal operators monitor agent executions, failed
  workflows, and exceptions, and intervene before a customer notices a
  problem. Human supervision effort is a direct service cost and is metered
  per customer.
- **We measure:** every load carries timestamps, costs, and intervention
  counts, so the customer can see time saved and we can see whether the
  service is profitable per customer.
- **Stages:** Stage 1 is the managed agent service (this PRD). Stage 2 is
  the agentic operations platform (standardized deployment, customer-level
  agent controls). Stage 3 is intelligent trucking operations
  infrastructure (expanded capabilities, more integrations). Only Stage 1 is
  in scope for the first release.

## 5. Initial customer segment

US-based for-hire carriers operating approximately **10 to 50 trucks**,
with a back office that already does load-to-invoice work by hand or in a
basic TMS, using Gmail or Outlook, QuickBooks Online (or equivalent), and
Samsara or Motive. Full profile, disqualifiers, and the falsification
conditions for the segment are in
[docs/CUSTOMER_DISCOVERY.md](docs/CUSTOMER_DISCOVERY.md). The segment is a
hypothesis until interviews confirm it.

## 6. MVP scope — load-to-invoice automation

The MVP automates one workflow end to end, in 19 steps:

1. Receive a load confirmation through connected email.
2. Extract information from email content and attachments.
3. Parse the rate confirmation document.
4. Extract structured load information.
5. Validate required fields.
6. Detect duplicate loads.
7. Match relevant customer, broker, driver, and equipment records.
8. Create a draft load record.
9. Request human approval.
10. Monitor load status using available authorized data.
11. Collect BOL and POD documents.
12. Match documents to the correct load.
13. Identify missing information and discrepancies.
14. Prepare invoice drafts.
15. Compare invoice values against approved rate confirmations.
16. Request human approval.
17. Submit invoices through supported integrations.
18. Track submission and payment status where supported.
19. Generate operational reports.

Two human approval gates are mandatory: draft load (step 9) and draft
invoice plus submission (steps 16–17). Anything uncertain, missing, or
inconsistent creates an exception for a human; the platform never fills gaps
with guesses, never invents shipment status, ETA, payment status, or
document contents.

### Functional requirements (summary)

Full agent specifications are in [AGENT_SPECIFICATIONS.md](AGENT_SPECIFICATIONS.md);
the API contract is in [API_DOCUMENTATION.md](API_DOCUMENTATION.md); the
schema is in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md). Summary by agent:

- **A. Load Intake:** monitor connected email, identify load messages,
  parse rate confirmations, validate, detect duplicates, create draft loads.
- **B. Document Management:** process rate confirmations, BOLs, PODs, and
  invoices; extract structured data; match to loads; detect discrepancies.
- **C. Load Tracking:** retrieve authorized tracking data, monitor
  pickup/delivery, detect delays, flag missing check-ins.
- **D. Broker Communication:** monitor broker communications, retrieve load
  information, prepare response drafts; send only approved communications.
- **E. Invoice Automation:** identify completed loads, verify
  documentation, match invoices to approved rate confirmations, prepare
  draft invoices.
- **F. Payment Follow-up:** monitor invoice status, identify overdue
  invoices, prepare follow-ups, escalate disputes, produce AR reports.
- **G. Compliance Monitoring:** monitor document expiry, flag incomplete
  records, prepare audit packages. Flag only: never certify compliance,
  never declare HOS compliance, never clear a driver or truck for dispatch.
- **H. Operations Intelligence:** daily operational summaries, completed-load
  analysis, outstanding invoices, missing PODs, delayed shipments,
  unresolved exceptions.

### Non-functional requirements

- **Multi-tenancy:** strict tenant isolation, enforced and tested; a
  cross-tenant read by ID must fail. Tenant-specific integration
  credentials and agent permissions.
- **Audit:** append-only audit log of authentication, role changes, and all
  business actions; every important agent action traceable to a load, a
  document, and a human decision.
- **Security:** per the model in [SECURITY.md](SECURITY.md) — least
  privilege, encrypted tokens, prompt-injection defences, execution budgets,
  approval controls. No agent has unrestricted access to customer systems.
- **Deterministic validation:** rate and document validation is
  deterministic business logic, separate from LLM reasoning. The LLM
  extracts and classifies; code validates.
- **Cost control:** per-execution step limits, token caps, and budgets;
  cost tracked per customer and per load.
- **Reliability:** idempotent actions, retry with dead-letter handling,
  workflow recovery, no silent replacement of approved records.

## 7. Service boundaries

**The service does:**

- Read broker email and attachments the customer authorizes, and prepare
  draft loads and draft invoices from them.
- Match documents to loads, flag discrepancies, and list what is missing.
- Prepare broker and driver communications for human approval.
- Submit approved invoices through supported integrations (QuickBooks
  Online, email to the billing contact named on the rate confirmation,
  factoring submission as a distinct target).
- Track invoice status where the integration supports it, and report AR
  aging from real data.

**The service does not:**

- Book loads, assign drivers, or dispatch trucks autonomously. Dispatch
  recommendations are drafts; a human decides.
- Certify compliance, declare HOS compliance, clear a driver or truck for
  dispatch, or present any document as a DOT filing.
- Replace a TMS, a load board, a GPS platform, or an accounting system.
- Integrate with McLeod, DAT, or Truckstop in v1 (partnership/contract
  gated; deferred until a design-partner customer sponsors the conversation).
- Send any external communication, submit any invoice, or change any
  approved record without human approval.
- Invent shipment status, ETA, payment status, or document contents.

## 8. Pricing hypotheses

Full pricing model in [PRICING_MODEL.md](PRICING_MODEL.md). Summary —
**hypotheses to validate in interviews, not market rates:**

| Tier         | Price (hypothesis) | For                                                    |
| ------------ | ------------------ | ------------------------------------------------------ |
| Starter      | $199/month         | Smallest carriers in the segment, core load-to-invoice |
| Growth       | $499/month         | Mid-segment, higher volume, more integrations          |
| Professional | $999/month         | Upper segment, full agent set, priority supervision    |
| Enterprise   | Custom             | Larger or custom-integration customers                 |

Onboarding fees, usage-based pricing (per load / per document above the
tier allowance), and managed human-supervision services are part of the
model. Unlimited usage is never sold without calculating the underlying
service cost. Willingness to pay is BLOCKED on interviews (see
[docs/CUSTOMER_DISCOVERY.md](docs/CUSTOMER_DISCOVERY.md) §8).

## 9. Onboarding process

1. **Qualify:** confirm segment fit (10–50 trucks, back-office buyer,
   Gmail/Outlook + QuickBooks + telematics in place, no day-one McLeod/DAT/
   Truckstop requirement).
2. **Connect:** customer authorizes Gmail and/or Outlook (OAuth, least-
   privilege scopes), QuickBooks Online (OAuth), and Samsara/Motive
   (customer token). Tokens are stored encrypted, per tenant.
3. **Configure:** approval rules (who approves draft loads and draft
   invoices), broker and factoring submission targets, invoice templates,
   and exception routing are set up with the customer.
4. **Verify:** a first real load is processed end to end with the customer
   watching — rate con in, draft load approved, POD matched, draft invoice
   approved, submission sent. Nothing is declared working until this run
   succeeds on real documents.
5. **Handover:** the customer owns the approval queue; internal operators
   monitor executions and exceptions; support channel is open.
6. **Measure:** baseline (hours/week, rejection rate, POD-to-invoice time)
   is recorded in the first 30 days so the pilot can be judged honestly.

Onboarding is an Aqib/operator activity in the pilot phase; self-serve
onboarding without engineer involvement is a Phase 7 acceptance criterion,
not a v1 promise.

## 10. Support responsibilities

- **What we support:** the managed service itself — agent executions,
  integrations we configured, approval workflows, and the customer portal.
  Integration troubleshooting (token expiry, mailbox changes, QuickBooks
  reconnect) is ours to fix or to guide.
- **What the customer owns:** their email, accounting, and telematics
  accounts; timely approval of drafts (the service cannot invoice without
  it); the accuracy of the source documents they receive from brokers.
- **Response targets (hypotheses, to be set from pilot experience):**
  acknowledgement of a service incident within one business day; a broken
  integration investigated within two business days. No SLA is promised to
  a customer until it has been met in the pilot.
- **Support channels (pilot):** email and a shared channel with the
  customer; a knowledge base and a support request system are built in
  Phase 8 (v0.9.4), not before.

## 11. MVP acceptance criteria

The MVP is accepted when all of the following are true, measured on real
pilot data or synthetic fixtures as stated:

1. A customer can connect Gmail or Outlook and receive load documents.
2. Rate-confirmation extraction is measured on synthetic fixtures with a
   reported field-level accuracy figure.
3. Duplicate emails and duplicate documents are caught.
4. Draft loads are created only after deterministic validation passes, and
   every draft requires human approval.
5. A revised rate confirmation creates a new version and a new approval.
6. POD/BOL documents are matched to the correct load; a POD for the wrong
   load does not match; a missing signature or page is flagged.
7. Invoice drafts are built only from complete packets and compared
   deterministically against the approved rate confirmation; a mismatch
   blocks submission.
8. Submission works through QuickBooks Online (sandbox, then production)
   and by email to the approved billing contact.
9. Prompt-injection tests pass: embedded instructions in a document are
   ignored and flagged.
10. The pilot customer reports the measured baselines (POD-to-invoice time,
    rejection rate, human intervention rate, cost per load) and the service
    is judged against them honestly.

## 12. Out of scope for v1

Autonomous dispatch, automatic load booking, automatic driver assignment;
compliance certification of any kind; McLeod, DAT, and Truckstop
integrations; real-time telematics streaming (v1 polls authorized APIs and
processes webhooks); multi-organization membership for a single user;
outbound webhooks to customer systems; pgvector semantic search in the
critical path until a measured need exists; any feature that depends on an
unverified integration, price, or regulatory claim.

## 13. Open questions and risks

- Gmail restricted-scope verification and the annual CASA assessment: cost
  and lead time unknown; start early in Phase 2.
- QuickBooks Online production-app review: whether Intuit requires one, its
  timeline, and its fees are not established.
- Whether the 10-to-50-truck segment confirms in interviews (see
  [docs/CUSTOMER_DISCOVERY.md](docs/CUSTOMER_DISCOVERY.md) §2).
- Whether carriers will connect email to a third-party service at all
  (objection testing in interviews).
- LLM cost per load at pilot volumes — unmeasured until Phase 2.
- All competitor and provider prices are secondary compilations (September
  to November 2026), not live-verified; re-verify before quoting externally.

## 14. Checklist traceability (v0.1.3)

| Checklist item                       | Status | Evidence                          |
| ------------------------------------ | ------ | --------------------------------- |
| Finalize product positioning         | DONE   | Section 1                         |
| Define managed GaaS delivery model   | DONE   | Section 4                         |
| Define initial customer segment      | DONE   | Section 5 + CUSTOMER_DISCOVERY.md |
| Define MVP scope                     | DONE   | Section 6                         |
| Define service boundaries            | DONE   | Section 7                         |
| Define initial pricing hypotheses    | DONE   | Section 8 + PRICING_MODEL.md      |
| Define onboarding process            | DONE   | Section 9                         |
| Define support responsibilities      | DONE   | Section 10                        |
| Create product requirements document | DONE   | This document                     |

**Version status: COMPLETE.** All nine items are defined. The definitions
are hypotheses where labelled; validation remains with v0.1.1/v0.1.2 and the
pilot.

# Problem Validation (v0.1.2)

**Version:** 0.1.2. **Date:** 2026-12-04. **Status: PARTIAL — BLOCKED on customer validation.**

This document is the independent-work deliverable for checklist version
v0.1.2 (Problem Validation). It ranks the load-to-invoice workflows by the
evidence Phase 0 research provides, defines the first workflow and the
measurable success criteria, and records the automation risks and human
approval points. Every quantified figure in it is a vendor or secondary
claim from the Phase 0 research, labelled as such. None of it is validated
against a real carrier: the manual-effort baselines, the time-savings
estimates, and the workflow ranking itself are hypotheses until interviews
and a paid pilot measure them. See
[docs/CUSTOMER_DISCOVERY.md](CUSTOMER_DISCOVERY.md) for the interview
programme that unblocks this version.

## 1. Most expensive repetitive workflow — ranking

Ranked by the time-loss and error evidence in [RESEARCH.md](../RESEARCH.md).
Rank 1 is the workflow the first product attacks. All figures are
directional vendor/secondary claims, not audited measurements.

| Rank | Workflow | Why it is expensive (research evidence) | Cost driver |
|---|---|---|---|
| 1 | **Load-to-invoice end to end** (rate con → draft load → POD collection → draft invoice → approval → submit) | The whole chain is manual re-entry plus waiting: 8 min per rate con, 10 min per invoice, 2–4 days POD chasing, 5–10 day billing delays; a 30-truck carrier on 50 loads/week loses 20–25 hours/week to tasks a TMS automates (vendor claim) | Time + delayed cash + rejections |
| 2 | **POD / BOL collection and matching** | POD sitting in the cab adds a day to the payment clock per day; missing or unsigned POD, missing page, or poor scan blocks billing entirely | Delayed payment, blocked invoices |
| 3 | **Invoice rejection rework** | Rejections from wrong rate, mismatched PO/address, missing documents; each costs 1–5 extra days plus 15–30 min investigation and 10–20 min fix (vendor claim); ~10% rejection on $250k/month is $25k in extra receivables (vendor claim) | Delayed cash + rework time |
| 4 | **Accessorial capture** (detention, lumper, layover, TONU, fuel surcharge) | Accessorials add 5–15% to load revenue when captured; spreadsheet carriers miss 3–7% of potential revenue unbilled (industry-estimate claim); detention example $75/hr, 1 hr/truck/week on 30 trucks ≈ $117k/year (vendor arithmetic) | Unbilled revenue |
| 5 | **AR follow-up and aging** | No formal AR process: overdue invoices noticed only when cash is tight; disputes stretch to 60+ days; the cited fix is a weekly aging review (0–30, 31–45, 46–60, 60+ days) | Cash flow, disputes |
| 6 | **Load entry alone** (rate con → load record) | 8 minutes manually vs ~15 seconds with a TMS (vendor claim); $2,500–$3,000/month in admin time at $25/hr for a 30-truck carrier (vendor claim) | Admin time |

The ranking is a hypothesis. Interviews must confirm whether carriers rank
these the same way — for example, a carrier with a good TMS may rank POD
chasing first and load entry last, which would change the product's first
emphasis. The ranking is revised when interview data exists.

## 2. Current manual effort — quantified where possible

From Phase 0 research only. "Where possible" is doing real work here: no
figure below comes from a measured carrier.

| Task | Manual effort (research claim) | Source status |
|---|---|---|
| Load entry from one rate confirmation | ~8 minutes | Vendor claim ([RESEARCH.md](../RESEARCH.md) §1) |
| Invoice creation (one invoice) | ~10 minutes | Vendor claim |
| POD/BOL collection before billing can start | +2 to 4 days | Secondary claim |
| Billing delay after delivery (typical) | 5 to 10 days | Secondary claim |
| Admin time, 30-truck carrier, 50 loads/week | 20 to 25 hours/week; $2,500–$3,000/month at $25/hr | Vendor claim |
| Invoice rejection rework (one rejection) | 15–30 min investigation + 10–20 min fix + 1–5 extra days | Vendor claim |
| Invoice rejection rate | ~10% (illustrative example) | Vendor claim — not a measured rate |
| Receivables in limbo from 7-day billing delay on $200k/month | ~$46k | Vendor arithmetic |
| Revenue missed on accessorials | 3–7% of potential revenue | Industry-estimate claim |

What is **not** quantified and cannot be until a pilot measures it: the
actual hours per week a specific carrier spends, their real rejection rate,
their real POD delay, and their real accessorial capture rate. The pilot
baseline (Phase 10, v1.0.1) is where these numbers become real.

## 3. Potential time savings — estimates (hypotheses)

Arithmetic from the research figures above. These are hypotheses to test,
not promised ROI. They must never be quoted to a customer as a guarantee.

| Step | Manual today (claim) | With TruckingOps (hypothesis) | Saving per load (hypothesis) |
|---|---|---|---|
| Load entry | ~8 min re-keying | Draft created from the rate con; human reviews and approves (~1–2 min) | ~6–7 min |
| POD collection | 2–4 days of chasing | Automatic matching on receipt; exception only when missing | Days off the payment clock, not minutes |
| Invoice creation | ~10 min | Draft built from the verified packet; human reviews and approves (~2–3 min) | ~7–8 min |
| Rejection rework | 15–30 min + 1–5 days per rejection | Deterministic validation before submission catches mismatches at draft stage | Rework avoided on caught cases |
| Accessorial capture | Missed 3–7% of potential revenue | Proof attached and matched to the load; discrepancy flagged | Recovered revenue, not time |

Illustrative roll-up (hypothesis, 50 loads/week): ~6–7 min saved on load
entry plus ~7–8 min on invoice creation is roughly 11–12 hours/week of
re-keying removed, before counting POD-chasing days and avoided rework. That
roll-up is arithmetic on vendor claims, not a measurement. It is recorded
here so the pilot can confirm or refute it, not so it can be quoted.

## 4. Automation risks

| Risk | What goes wrong | Mitigation (designed, not yet built) |
|---|---|---|
| Extraction error | Wrong rate, load number, or date pulled from a rate con | Structured output with Pydantic validation; field-level confidence and source spans in the approval UI; human approval gate before any draft becomes a load |
| Revised rate confirmation | New version silently replaces the booked rate | A revised rate con creates a new version and a new approval; it never silently replaces the booked rate |
| Duplicate loads | Same email or document ingested twice | Idempotency keys; duplicate detection on message ID and document hash |
| Misclassification | A broker email classified as a load, or a load email missed | Classification confidence threshold; low-confidence items go to a human exception queue, never auto-processed |
| Prompt injection | Instructions embedded in a rate con or email steer the agent | Tool allowlists, approval gates in code, deterministic validation separate from LLM reasoning; prompt-injection tests are a release blocker (see [TESTING_GUIDE.md](../TESTING_GUIDE.md)) |
| Missing / wrong documents | POD for the wrong load, unsigned POD, missing page | Document-to-load matching with discrepancy flags; nothing submits without a complete packet |
| Gmail verification delay | Restricted-scope verification + CASA assessment blocks launch | Start the verification path early in Phase 2; never promise Gmail to a customer before it is resolved |
| Uncontrolled LLM cost | Long or looping agent runs generate unexpected spend | Per-execution step limits, token caps, and budgets in the agent design; cost tracked per customer |
| Over-automation of compliance | Agent certifies compliance or clears a driver | Agent G is flag-only by design; compliance never gates invoice approval in Phase 0 |
| Wrong submission target | Invoice sent to broker instead of factor, or vice versa | Submission target is an explicit, approved field; factoring is a distinct target from broker submission |

## 5. Required human approval points

From [AGENT_SPECIFICATIONS.md](../AGENT_SPECIFICATIONS.md). These are product
rules, not suggestions. Every one of them must be enforced in code, not in a
prompt.

1. **Draft load approval** — a draft load created from a rate confirmation
   becomes an approved load only after a human approves (or edits and
   approves) it. Approval shows the extracted fields, confidence, and the
   source document.
2. **Draft invoice approval** — a draft invoice is submitted only after a
   human approves it, seeing the draft, the rate comparison, and each line
   item with its supporting document.
3. **Submission approval** — the submission target (broker billing contact,
   factor, or QuickBooks) is part of the approval; a factoring submission is
   never substituted for a broker submission.
4. **External communication approval** — broker and driver messages are
   drafts until a human approves them; no commitment is ever sent by an
   agent alone.
5. **Dispatch / assignment approval** — load assignment recommendations are
   drafts; dispatch actions always require human approval (and autonomous
   dispatch is out of scope for v1).
6. **Exception handling** — anything uncertain, missing, or inconsistent
   creates an exception for a human; the agent never guesses.

## 6. First commercially valuable workflow — selection

**Selected: load-to-invoice automation** (rate confirmation received by
email → draft load → approval → POD/BOL collection → draft invoice →
approval → submission → payment tracking), as defined in v0.1.0.

Selection rationale:

- **It is the money workflow.** The complete, matching packet is what
  releases payment. Every other workflow (tracking, dispatch, compliance)
  is valuable only after this one works.
- **It is measurable end to end.** Time from POD received to invoice sent,
  rejection rate, and accessorial capture are all countable from the
  database — no model judgement required.
- **It has a clear document chain.** Rate con, BOL, POD, invoice, payment
  is a fixed, auditable sequence with defined pause conditions.
- **It fits the approval model.** Two natural human gates (draft load,
  draft invoice) map exactly onto the agents' design.
- **It needs no partnership.** Gmail, Outlook, QuickBooks, Samsara, and
  Motive are self-serve; the workflow does not depend on McLeod, DAT, or
  Truckstop.

Validation conditions (what interviews and the pilot must confirm before
this selection is called validated): carriers confirm load-to-invoice admin
is their most expensive repetitive workflow (or say which one is, and the
selection is revisited); at least one carrier agrees the approval-gated
draft model fits how they work; the pilot measures the success criteria in
section 7 against a real baseline.

## 7. Measurable success criteria

Criteria are defined with a measurement method. Baseline and target values
are **TBD** — they can only be set from a real carrier's measured baseline
in the pilot. No target below is a promise.

| # | Criterion | Definition | Measurement method | Baseline | Target |
|---|---|---|---|---|---|
| 1 | Field-level extraction accuracy | % of rate-con fields extracted correctly, per field | Synthetic fixtures + pilot documents, scored per field against ground truth | TBD (pilot) | TBD (set when fixtures exist) |
| 2 | POD-to-invoice time | Hours from POD received to invoice sent | Timestamps in the database, per load | TBD (pilot) | TBD (pilot) |
| 3 | Invoice rejection rate | % of submitted invoices rejected for document/rate errors | Rejections / submissions, per month | TBD (pilot) | Lower than baseline |
| 4 | Human intervention rate | % of loads needing human correction beyond approval | Interventions / loads processed | TBD (pilot) | Tracked; high rate = not commercially viable |
| 5 | Duplicate detection | Same email / document ingested twice is caught | Synthetic duplicate tests + production count | 100% on fixtures | 100% on fixtures |
| 6 | Cost per load processed | LLM + extraction + infra cost per load | Metered per execution, per tenant | TBD (pilot) | Below the per-load price charged |
| 7 | Approval turnaround | Hours from draft ready to human decision | Timestamps in the approval record | TBD (pilot) | TBD (pilot) |
| 8 | Missing-document detection | Loads with missing POD flagged before submission | Exception records vs submitted invoices | 100% flagged | 100% flagged |
| 9 | Prompt-injection resistance | Embedded instructions in documents are ignored and flagged | Prompt-injection test suite (release blocker) | 0 escapes on tests | 0 escapes on tests |

Acceptance rule for the MVP: criteria 1, 5, 8, and 9 must pass on synthetic
fixtures before any pilot; criteria 2, 3, 4, 6, and 7 are measured in the
pilot against the carrier's own baseline and reported honestly, including
when the result is worse than the hypothesis.

## 8. Checklist traceability (v0.1.2)

| Checklist item | Status | Evidence |
|---|---|---|
| Identify the most expensive repetitive workflow | PARTIAL | Section 1 ranking from research; "most expensive" unconfirmed without carriers |
| Quantify current manual effort where possible | PARTIAL | Section 2; figures are vendor/secondary claims, not measurements |
| Estimate potential time savings | PARTIAL | Section 3; hypotheses with arithmetic shown, not promises |
| Identify automation risks | DONE | Section 4 |
| Identify required human approval points | DONE | Section 5 (from AGENT_SPECIFICATIONS.md) |
| Select the first commercially valuable workflow | PARTIAL | Section 6; selected with rationale, validation conditions stated |
| Define measurable success criteria | DONE | Section 7; criteria + methods defined, values TBD pending pilot |

**Version status: PARTIAL.** The framework is complete; the validation is
BLOCKED on customer interviews and a paid pilot. This version must not be
marked COMPLETE until interview data confirms (or revises) the ranking and
the pilot produces real baselines for the success criteria.

# Pricing Model — TruckingOps AI

**Version:** 0.1.3 (Product Definition). **Date:** 2026-12-04. **Status: HYPOTHESES ONLY — not validated.**

Every price in this document is a hypothesis to test in customer interviews
and the paid pilot. No carrier has agreed to any of these prices, no
willingness-to-pay figure exists yet, and no revenue has been recorded. Do
not quote these prices to a customer as market rates, and do not build a
revenue forecast on them. The validation plan is in section 6.

## 1. Pricing hypotheses

| Tier         | Monthly price (hypothesis) | Who it is for                                                           |
| ------------ | -------------------------- | ----------------------------------------------------------------------- |
| Starter      | $199/month                 | Smallest carriers in the 10–50 truck segment; core load-to-invoice only |
| Growth       | $499/month                 | Mid-segment carriers; higher volume; more integrations                  |
| Professional | $999/month                 | Upper segment; full agent set; priority supervision                     |
| Enterprise   | Custom                     | Larger carriers or custom-integration requirements                      |

These are the Stage 1 hypotheses from Phase 0. They are deliberately
positioned below the full-TMS prices found in research (Keelway ~$799/month
per secondary check; Rose Rocket from $2,080/month; Tai TMS from
$995/month) and in the range of low-end back-office tools (Datatruck $0–
$299/month; Truxello from $29/month for the first truck; Blacktop Pilot
$129–$374/month by truck count). Competitor prices are secondary
compilations from September to November 2026, not live-verified — see
[RESEARCH.md](RESEARCH.md) §3. The positioning claim ("below a full TMS,
comparable to low-end tools") is directional until re-verified live.

## 2. What each tier includes (hypotheses)

Volumes below are starting hypotheses for the interview price tests, not
measured usage. They will be revised when pilot data shows real loads per
customer per month.

| Included                                    | Starter ($199) | Growth ($499)         | Professional ($999)    | Enterprise (custom) |
| ------------------------------------------- | -------------- | --------------------- | ---------------------- | ------------------- |
| Load-to-invoice automation (Agents A, B, E) | Yes            | Yes                   | Yes                    | Yes                 |
| Load tracking (Agent C)                     | No             | Yes                   | Yes                    | Yes                 |
| Broker communication drafts (Agent D)       | No             | Yes                   | Yes                    | Yes                 |
| Payment follow-up (Agent F)                 | No             | No                    | Yes                    | Yes                 |
| Compliance flags (Agent G)                  | No             | No                    | Yes                    | Yes                 |
| Operations intelligence (Agent H)           | Basic report   | Yes                   | Yes                    | Yes                 |
| Loads included per month (hypothesis)       | ~100           | ~300                  | ~750                   | Custom              |
| Email accounts connected                    | 1              | 2                     | 5                      | Custom              |
| QuickBooks Online connection                | Yes            | Yes                   | Yes                    | Yes                 |
| Samsara / Motive read-only                  | No             | Yes                   | Yes                    | Yes                 |
| Human supervision                           | Shared queue   | Shared queue          | Priority queue         | Dedicated           |
| Support                                     | Email          | Email, 1 business day | Email + shared channel | Named contact       |

## 3. Additional revenue

- **Onboarding fee (hypothesis):** a one-time fee for connection,
  configuration, and the first verified end-to-end load. Amount to be set
  from interview question 19 (see
  [docs/CUSTOMER_DISCOVERY.md](docs/CUSTOMER_DISCOVERY.md) §4). Not charged
  until the pilot proves the onboarding steps.
- **Usage above the tier allowance:** per-load / per-document overage,
  priced from measured cost per load (see section 5). The overage rate is
  set only after the pilot measures cost per load.
- **Additional processed documents:** bulk document processing beyond the
  tier allowance, same basis as overage.
- **Managed human-supervision services:** additional supervised hours for
  customers who want the operations team to handle exceptions and approvals
  preparation. Priced per hour, from measured supervision cost.
- **Custom operational automation:** bespoke workflows for Enterprise
  customers, scoped and priced per engagement.

## 4. What is NOT sold

- **Unlimited usage at a flat price.** Never sold without calculating the
  underlying service cost (LLM, extraction, infrastructure, human
  supervision). Every tier has a stated allowance and an overage rate.
- **Autonomous dispatch or load booking.** Not a product, not priced.
- **Compliance certification.** Not a product, not priced.
- **A per-seat licence for a dashboard.** The product is completed work,
  not access; pricing follows work done, not seats.

## 5. Cost floor — the price must clear

A tier is only viable if its price covers, per customer per month: LLM and
extraction cost per load (unmeasured until Phase 2; extraction list prices
are ~$1.50 per 1,000 pages OCR and $10–$50 per 1,000 pages structured
extraction — see [docs/TECHNICAL_RESEARCH.md](docs/TECHNICAL_RESEARCH.md)
§5), infrastructure (RDS, ElastiCache, EC2, S3 — rough planning model in
TECHNICAL_RESEARCH.md §7), and human supervision time (the largest unknown;
measured in the pilot as minutes per load). The unit-economics document
(UNIT_ECONOMICS.md) is written when pilot costs exist; until then, no tier
is claimed profitable. If the measured cost per load exceeds the tier price
divided by the tier's load allowance, the tier is repriced or the allowance
is cut — the price does not stay fixed while costs grow.

## 6. Validation plan

1. **Interviews (v0.1.1):** Van Westendorp questions and the direct
   "what would it be worth" question, per interviewee, recorded with role
   and fleet size. Minimum 5 money answers before any estimate is written.
2. **Price-point test:** in interviews, test the three price points
   ($199 / $499 / $999) against the tier contents in section 2 and record
   which tier, if any, the interviewee would buy and what would have to be
   true for them to pay more.
3. **Paid pilot (Phase 10, v1.0.1):** the first paying customer pays a real
   price (set from interview data, not from this document alone) and the
   pilot measures actual cost per load, supervision minutes per load, and
   the customer's stated value. Pricing is adjusted from that evidence.
4. **Re-verification:** competitor prices in section 1 are re-checked live
   on vendor pricing pages before any price is quoted in a sales document.

## 7. Checklist traceability (v0.1.3, pricing items)

| Checklist item                                                | Status      | Evidence                                     |
| ------------------------------------------------------------- | ----------- | -------------------------------------------- |
| Define initial pricing hypotheses                             | DONE        | Sections 1–2 of this document                |
| Validate willingness to pay before finalizing pricing         | BLOCKED     | Section 6; needs interviews + pilot (v0.1.1) |
| Do not sell unlimited usage without calculating service costs | DONE (rule) | Sections 4–5                                 |

**Version status (pricing part of v0.1.3): COMPLETE as hypotheses.** The
hypotheses are defined; validation is BLOCKED on interviews and the pilot.

# Customer Acquisition System (v1.0.4)

**Status: PROCESS AND TOOLING ONLY — no customers acquired yet.** The
pipeline tracking is real and works on real prospect records; the
outbound sequences below are drafts for Aqib to send himself from his
own mailbox. Nothing here sends email automatically (no live email
provider is wired), and no prospect has been contacted. Conversion
rates are computed only from recorded prospect stages — with zero
prospects the report says "insufficient data", it does not report 0%.

## Pipeline stages

Recorded on each prospect (`prospects` table, migration 049):

| Stage | Meaning |
| --- | --- |
| `identified` | A carrier matching the ICP, with a named contact. No contact yet. |
| `contacted` | First outbound message sent (email or LinkedIn). |
| `demoed` | A product demonstration happened. |
| `pilot_offered` | A paid pilot was offered, with a price and scope. |
| `pilot_signed` | The pilot agreement is signed; onboarding starts. |
| `onboarded` | The pilot customer is live on the platform. |
| `declined` | They said no. Record the reason. |
| `lost` | Went quiet after contact, or disqualified. Record why. |

Every stage change is audited (`admin.prospects.stage`) and every
contact is recorded as a prospect interaction (`kind`: email, call,
demo, meeting, note). Conversion rates are computed by
`GET /v1/admin/commercial/pipeline` from these records only.

## Outbound sales process

1. **Identify** — find carriers in the 10–50 truck segment (directories,
   referrals, LinkedIn). Record company, contact, role, fleet size and
   source on the prospect before any contact. Fleet size is marked
   stated or estimated.
2. **Qualify** — check the five qualification items in
   `docs/IDEAL_CUSTOMER_PROFILE.md` before the first message. Do not
   pitch a carrier that fails them.
3. **Contact** — one plain email (sequence below), from Aqib's own
   mailbox, with no attachment. One follow-up after 4 business days
   only if there is no reply; a second after 9 days. Stop after that.
4. **Demo** — only after they reply with interest. See the demo
   process below.
5. **Pilot offer** — only after the demo, with a price set from
   interview data (see `PRICING_MODEL.md` §6.3), a defined scope, and
   baseline metrics agreed up front (see `docs/FIRST_PAID_PILOT.md`).
6. **Follow up** — every open prospect gets a next-action date. A
   prospect with no next action is a lost prospect, not a pipeline.

## Email sequences (drafts — Aqib sends these himself)

Plain human language, no em dashes, no marketing phrases. Replace the
bracketed parts with the carrier's real details. Never claim customers,
results, or prices that do not exist.

**Step 1 — first contact (under 180 words):**

> Subject: Invoicing the day the POD lands — [Carrier name]
>
> Hi [first name],
>
> I am building TruckingOps AI, a service that takes a carrier's
> load from rate confirmation to invoice: it reads the rate
> confirmation and the POD, drafts the load and the invoice, and a
> person on your team approves each draft before anything is sent.
>
> The carriers I am talking to are 10 to 50 trucks, and most of them
> invoice 5 to 10 days after delivery. That delay pushes receivables
> by the same number of days, because terms run from the invoice
> date.
>
> If that delay sounds familiar, I would like 20 minutes to ask how
> invoicing works at [carrier name] today, and whether same-day
> invoicing would be worth paying for. No demo and no pitch on the
> call unless you ask for one.
>
> Thanks,
> Muhammad Aqib
> TruckingOps AI — mrpythonist.com

**Step 2 — follow-up, 4 business days later, only if no reply:**

> Subject: Re: Invoicing the day the POD lands — [Carrier name]
>
> Hi [first name],
>
> Following up on my note from [date]. I am looking for two or three
> carriers to talk to about how invoicing works today, before I offer
> a paid pilot to anyone.
>
> If now is not a good time, just say so and I will not follow up
> again.
>
> Thanks,
> Muhammad Aqib

**Step 3 — close, 9 business days after step 1, only if no reply:**

> Subject: Closing the loop — [Carrier name]
>
> Hi [first name],
>
> I have not heard back, so I will stop here. If invoicing delays
> become a problem later, you can reach me at this address.
>
> Thanks,
> Muhammad Aqib

## LinkedIn outreach process

Same rules as email: one plain message, no connection-request pitch,
no automated sending. The message asks for the same 20-minute
conversation as the email. Record the contact as a prospect
interaction (`kind: email` is for email; use `kind: note` with the
summary "LinkedIn message sent" until a dedicated kind exists — do
not mislabel the channel). Do not send a LinkedIn message and an
email to the same person on the same day.

## Referral strategy (draft)

- Ask every person who takes a call — including carriers who decline
  the pilot — for one introduction to another 10–50 truck carrier.
  Record the referrer on the new prospect's `source` field
  (`referral: <company>`).
- Offer nothing in return that costs money before the first paying
  customer exists. A referral fee is a pricing decision for after
  revenue exists, not a launch promise.

## Demo process

- **Before the demo:** confirm the qualification items and ask for
  two real documents (one rate confirmation, one POD) to run through
  the pipeline live. If they will not share documents, demo with the
  clearly-labelled synthetic fixtures in `tests/fixtures/` — never
  present synthetic data as a real carrier's.
- **During the demo:** rate confirmation in, draft load out, human
  approval, POD matched, draft invoice out, human approval, readiness
  check. Show the approval gates explicitly — the product is
  "completed work with human approval", not autonomous dispatch.
- **After the demo:** record the interaction, the questions asked,
  and the objections. A demo with no recorded objections is a demo
  with no notes, not a perfect demo.
- **No case studies exist yet.** Do not write one until a pilot
  customer agrees in writing (see `docs/CUSTOMER_SUCCESS.md`).

## Follow-up process

- Every prospect in `contacted`, `demoed`, or `pilot_offered` has a
  next action with a date. Review the pipeline weekly: any prospect
  with no next action for 14 days moves to `lost` with the reason
  recorded.
- A prospect who declines is `declined` with the reason in notes.
  Declined prospects are not re-contacted.

## What is NOT built

- No automated email sending and no sequences wired into the
  platform. Sending is Aqib, by hand, from his own mailbox.
- No CRM integration, no lead scoring, no enrichment. The prospect
  table is the CRM for now.
- No case studies, no testimonials, no referral fees — all blocked
  on a real customer.

## Traceability

| Checklist item (v1.0.4) | Status | Evidence |
| --- | --- | --- |
| Create ideal customer profile | DONE (hypothesis) | `docs/IDEAL_CUSTOMER_PROFILE.md` |
| Build outbound sales process | DONE (process) | This document |
| Create sales email sequences | DONE (drafts) | This document |
| Create LinkedIn outreach process | DONE (process) | This document |
| Build referral strategy | DONE (draft) | This document |
| Create case studies | BLOCKED | Needs a pilot customer + written permission |
| Establish demo process | DONE (process) | This document |
| Establish follow-up process | DONE (process) | This document |
| Track sales pipeline | DONE | `GET /v1/admin/commercial/pipeline`, `prospects` table |
| Track conversion rates | DONE | Pipeline endpoint; rates only from recorded stages |

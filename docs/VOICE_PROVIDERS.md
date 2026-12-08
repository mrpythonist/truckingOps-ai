# Voice-Agent Provider Research (v1.4.0)

Research only. No provider account exists, no provider is connected,
no calls are placed by the platform, and no dates or prices are
promised. This is the record a future provider decision starts from.

## What a provider would need to do

1. Place and receive phone calls on the customer's behalf, with a
   caller ID the customer owns.
2. Run an approved voice workflow (greeting, steps, guardrails) as a
   conversation — not a fixed recording — and stop or escalate when
   the guardrails say so.
3. Produce a call summary and outcome that staff can review, and
   record consent before any summary is stored.
4. Respect the approval gates: a voice workflow must never commit to
   a time, rate, or condition, and must never ask a driver to drive
   beyond legal hours.

## Candidates (unverified — confirm live before choosing)

- **Twilio Voice + Conversational AI.** The largest ecosystem;
  programmable voice, verified caller IDs, call recording with
  consent controls. Pricing is per-minute plus per-number; confirm
  current rates on Twilio's pricing page before quoting anything.
- **Vonage Voice API.** Programmable voice with similar primitives;
  confirm pricing and recording/consent behavior live.
- **Telnyx.** Programmable voice, often priced below Twilio;
  confirm pricing, number availability, and recording behavior live.
- **Plivo.** Programmable voice; confirm pricing and recording
  behavior live.

None of these has been trialled, and no pricing in this document is
a quote. The choice also depends on the customer's state footprint:
recording-consent law differs by state (one-party vs all-party), and
the provider's recording and consent controls must match the states
the customer operates in. That review is Aqib-only (legal advice,
not engineering).

## What "approved voice workflows" means in v1.4.0

The workflow table plus the call records are the workflow system:
a script, guardrails, an approval lifecycle, and outcome tracking.
Connecting a provider means adding a client that executes an
approved workflow as a conversation and writes the same call record
— the record shape does not change. Until a provider is chosen and
trialled, every call record is entered by staff.

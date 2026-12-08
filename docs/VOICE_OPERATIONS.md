# Voice and Communication Operations (v1.4.0)

Approved voice workflows and call records. Read this first: **this
is call record-keeping, not a telephony integration.** There is no
live voice provider, no phone numbers, and the platform places no
calls. A call record is entered by staff after a call (or by an
approved workflow run). What v1.4.0 adds is the approved workflow,
the record, the outcome tracking, and the consent rule — not a phone
call.

## Voice workflows

A workflow is a script plus guardrails for one kind of call
(`driver_call`, `broker_call`, `general`). Lifecycle: `draft` →
`approved` → `retired`, managed by a Platform Admin
(`POST /v1/admin/voice/workflows`, `.../approve`, `.../retire`).
Only an `approved` workflow can be attached to a call; a draft
workflow is rejected (409).

Two standard workflows are seeded approved (design content, the same
pattern as the seeded agent catalog):

- `driver_check_in` — confirm identity, location/status, ETA, needs,
  next check-in. Guardrail: never ask a driver to drive beyond legal
  hours; emergencies escalate to a human immediately.
- `broker_status_update` — confirm broker and load, give the status
  and ETA from the tracking record, report delays with the reason
  from the load record. Guardrail: only report what the records show;
  never commit to a new time, rate, or condition.

A tenant lists approved workflows at `GET /v1/voice/workflows`
(`communications:view`).

## Call records

`POST /v1/voice/calls` (`communications:manage`): direction
(inbound/outbound), party (driver/broker/other + name + phone),
optional workflow (must be approved), optional load, duration,
outcome. `GET /v1/voice/calls` filters by outcome, party type, or
load; `PATCH /v1/voice/calls/:id` updates the summary, outcome, or
duration.

Outcomes: `resolved`, `follow_up`, `escalated`, `no_answer`,
`voicemail`, `other`. `GET /v1/voice/outcomes` counts calls by
outcome and party type from real records; an organization with no
calls sees zeros.

## Consent and communication compliance

The rule is enforced in the service, not in a document:

- A call **summary** may only be stored when consent was recorded
  (`consent_recorded: true` with `consent_method` `verbal` or
  `written`). Storing a summary without consent is a 400, including
  when updating a call later.
- `consent_recorded` and `consent_method` must agree: recorded
  consent with method `none` is a 400, and a method with
  `consent_recorded: false` is a 400.
- A call without consent can still be recorded — outcome, duration,
  party — but never with a summary of what was said.

This is the minimum, not a legal opinion: recording laws differ by
state (one-party vs all-party consent), and the workflow guardrails
do not replace legal advice. Before any live provider is connected,
the consent flow must be reviewed against the states the customer
operates in.

## What is NOT here

- No voice-agent provider (see `docs/VOICE_PROVIDERS.md` for the
  research — no account exists, no provider is connected).
- No automated outbound calling. No call recording storage (there
  are no recordings to store). No transcription.
- No driver or broker phone numbers are seeded; every number on a
  call record was entered by staff.

## Security notes

- Workflow administration is Platform Admin only and audited. Call
  writes are tenant-scoped (`communications:manage`) and audited.
- Phone numbers are validated as dialable numbers only; no
  validation call is placed.

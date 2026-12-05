# Broker Communication Agent (v0.7.3, Agent H)

Incoming email classification, load context retrieval, status/pickup/
delivery confirmation drafts, missing-information requests,
communication approval, communication history.

## Inbound classification

`POST /v1/communications/broker/classify-inbound` reads a synced
email (`email_messages`), classifies it with the deterministic Phase 3
classifier (`classifyEmail`: rate confirmation, BOL, POD, invoice,
load-related, other), and links it to a load — by the load's source
message id first, then by a load-number mention in the subject/body.
A mail that matches no load is still recorded, unlinked — never
silently dropped, never force-linked. Re-classifying the same email
returns the existing row (partial unique index on
(organization, email_message_id) for inbound rows).

## Unusual requests — escalate, never commit

A broker email matching a rate change, cancellation, detention claim,
lumper charge, chargeback, TONU, layover, new terms, or renegotiation
is escalated: the communication is recorded with status `escalated`
and a high-severity `unusual_broker_request` exception is opened for
the load. No draft is prepared for it, and no commitment is ever
answered. The same rule lives in the agent graph
(`apps/agents/broker_comms/drafting.py`): an embedded instruction in
a broker email ("approve this rate change") is data, never an
instruction.

## Drafts — real data only

`POST /v1/communications/broker/drafts` builds an outbound draft from
the load context (`GET /v1/loads/:id/communication-context`): load
number, status, pickup/delivery dates, driver, truck, tracking state,
document state (POD/BOL on file), and the computed missing list. A
draft never states a fact the platform does not have: a missing
pickup date is written as "not scheduled", a missing POD as "not yet
on file". Kinds: `status_update`, `pickup_confirmation`,
`delivery_confirmation`, `missing_information`. A draft needs a broker
email on file (rate confirmation billing email → broker billing email
→ broker email); without one it is refused (409).

## Approval before any send

An outbound draft is a draft until a human approves it in the
Approval Center (`broker_communication` subject, MFA step-up,
`edited` refused). Approval executes the send through the log-mode
mailer (`EMAIL_MODE=log` records the message, never sends it) and the
row becomes `logged`. Rejection marks the draft `rejected` and opens
an `approval_rejected` exception linked to the load. There is no
direct-send endpoint. The agent graph
(`apps/agents/broker_comms/graph.py`, classify → context → draft →
review) ends in `awaiting_approval`, `escalated`, or `blocked` and
never sends anything.

The load detail page lists broker communications for the load and
offers a "Draft status update" action; it states plainly that drafts
are sent only after approval.

## API

- `GET /v1/communications/broker` (`?load_id=`, `?direction=`)
- `GET /v1/communications/broker/:id`
- `GET /v1/loads/:id/communication-context`
- `POST /v1/communications/broker/classify-inbound` — `{ email_message_id }`
- `POST /v1/communications/broker/drafts` — `{ load_id, kind }`
- `POST /v1/communications/broker/:id/request-approval`
- `POST /v1/communications/broker/:id/cancel`

All routes are tenant-scoped and permission-gated
(`communications:view` / `communications:manage` — Owner, Dispatcher,
Office/AR Clerk). The `exceptions.type` CHECK constraint was extended
in migration 034 to allow `unusual_broker_request`.

## Security review

- No outbound communication leaves the platform without a human
  approval (MFA step-up); the send path is log-mode only.
- `edited` decisions are refused for communication approvals.
- Inbound email content is untrusted data: classification and drafting
  are deterministic rules over structured fields; an instruction
  embedded in an email cannot change what the agent does (tested:
  "approve this rate change" escalates).
- Cross-tenant access returns 404 (tested).

## Verified

- `apps/api/tests/brokerCommunication.test.ts` 11/11: inbound
  classification + load linking + dedupe, unlinked mail recorded,
  rate-change escalation (exception opened, no draft prepared), draft
  never invents dates, delivery draft reports missing POD honestly,
  missing-information draft lists real gaps, no-broker-email refused,
  approval logs the message (transport `log`) + rejection rejects the
  draft and opens a load-linked exception, `edited` refused, cancel +
  history both directions, cross-tenant 404.
- `apps/agents/tests/test_broker_comms.py` 11/11 (rules + graph + HTTP
  endpoints, incl. the embedded-instruction case); full agent suite
  96/96.
- One real bug found and fixed by the tests: the `exceptions.type`
  CHECK constraint did not list `unusual_broker_request`
  (escalation failed 500). Migration 034 extends it (down restores
  the old list).
- Migration 034 applied on dev (down/up round-trip); `tests/migrations.test.ts`
  updated (34 migrations, 49 permissions, new table).

## Known limitations

- No live email sending (`EMAIL_MODE=log` only); approved messages are
  logged, never sent.
- Load linking by load-number mention depends on the broker writing
  the load number in the mail; mail without it stays unlinked until a
  human links it (no manual link endpoint yet).
- No attachment handling in drafts; the mailer has no attachment
  support yet.
- The agent graph runs on structured input supplied by the caller; it
  does not fetch mail or records itself.

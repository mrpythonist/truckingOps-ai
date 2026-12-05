# Driver Communication Workflows (v0.7.4)

Driver communication preferences, approved message templates,
pickup/delivery/document-collection reminders, escalation handling,
communication history.

## Preferences

`PUT /v1/drivers/:id/preferences` stores, per driver: preferred
channel (`sms` | `email` | `app`, default `sms`), quiet hours
(`HH:MM` start/end, UTC, overnight windows wrap past midnight),
language (default `en`), and an opt-out flag. `GET` reads them back.
Preferences are a full replace: omitted fields reset to their
defaults.

## Templates — approved before use

`POST /v1/communications/templates` creates a template (kind:
`pickup_reminder`, `delivery_reminder`, `document_reminder`,
`status_update`, `custom`; channel; optional subject; body). A new
template is **unapproved** and cannot be used: creating a message
from it is refused (409). `POST /v1/communications/templates/:id/approve`
(communications:manage, audited, approver recorded) approves it.

Rendering uses a strict placeholder allowlist:
`{{driver_first_name}}`, `{{driver_name}}`, `{{load_number}}`,
`{{pickup_date}}`, `{{delivery_date}}`, `{{truck_unit}}`,
`{{broker_name}}`, `{{load_status}}`, `{{missing_documents}}`. An
unknown placeholder refuses the render (400) at template creation
and at message creation — a template that says something the
platform cannot fill must be fixed, not sent half-empty. Dates render
in ISO form (`2026-12-10 08:00 UTC`); a missing date renders as
"not scheduled" — never invented. The same rules live in the Python
mirror (`apps/agents/driver_comms/render.py`), kept byte-identical
for the built-in templates.

## Reminders

`POST /v1/communications/reminders` creates a draft reminder for a
load: `pickup_reminder` (before the pickup date), `delivery_reminder`,
`document_reminder` (lists the real missing documents — signed POD,
bill of lading — computed from clean documents on file). The
organization's approved template of that kind is used when one
exists, else the documented platform default wording
(`BUILT_IN_TEMPLATES`). The message still requires approval before
sending either way.

## Escalation handling

- **Quiet hours**: a message created during the driver's quiet hours,
  or scheduled inside them, is refused (409) with the window named.
  Schedule outside quiet hours instead.
- **Opt-out**: a driver who opted out cannot be messaged (409) and a
  `communication_failed` exception is opened for the dispatcher.
- **No contact**: a driver with no email (email channel) or no phone
  (SMS/app channel) cannot be messaged (409) and a
  `communication_failed` exception is opened. Never a silent skip.
- **Inactive driver**: refused (409).

## Approval before any send

A driver message is a DRAFT until a human approves it in the
Approval Center (`driver_message` subject, MFA step-up, `edited`
refused). Approval executes the send: email goes through the
log-mode mailer; SMS and app channels have no provider wired, so
they are recorded as logged with transport `log` — never actually
delivered, never presented as sent. Rejection marks the message
`rejected` and opens an `approval_rejected` exception linked to the
load. A draft can be cancelled while still a draft. There is no
direct-send endpoint.

The load detail page lists driver messages for the load and offers a
"Draft pickup reminder" action (only when the load has a driver);
it states plainly that messages are sent only after approval.

## API

- `GET /v1/drivers/:id/preferences`, `PUT /v1/drivers/:id/preferences`
- `GET /v1/communications/templates` (`?kind=`), `POST /v1/communications/templates`
- `POST /v1/communications/templates/:id/approve`
- `GET /v1/communications/driver-messages` (`?driver_id=`, `?load_id=`, `?status=`), `GET /v1/communications/driver-messages/:id`
- `POST /v1/communications/driver-messages`
- `POST /v1/communications/reminders`
- `POST /v1/communications/driver-messages/:id/request-approval`
- `POST /v1/communications/driver-messages/:id/cancel`

All routes are tenant-scoped and permission-gated
(`communications:view` / `communications:manage` — Owner, Dispatcher,
Office/AR Clerk; reused from v0.7.3, no new permissions). Migration
035 also extends `approvals.subject_type` (adds `driver_message`)
and `exceptions.type` (adds `communication_failed`).

## Security review

- No driver message leaves the platform without a human approval
  (MFA step-up); the send path is log-mode only; SMS/app have no
  provider wired and are recorded, not delivered.
- `edited` decisions are refused for driver message approvals.
- Template rendering is a strict allowlist: a template cannot
  reference data the platform does not have, and cannot leak a field
  outside the allowlist (tested: `{{driver_ssn}}` refused).
- Cross-tenant access returns 404 (tested).

## Verified

- `apps/api/tests/driverCommunication.test.ts` 13/13: preferences
  round-trip, unapproved template refused, unknown placeholder
  refused, approved template renders real load data (dates in ISO
  form, no `{{` left), built-in default used when no approved
  template exists, document reminder names the real missing
  documents, quiet hours refused (immediate + scheduled), opt-out
  refused + exception opened, no-phone SMS refused + exception
  opened, approval logs the message (transport `log`) + rejection
  rejects and opens a load-linked exception, `edited` refused,
  cancel + history both directions, cross-tenant 404.
- `apps/agents/tests/test_driver_comms.py` 8/8 (rendering, missing
  dates, unknown placeholders, all built-in templates render, quiet
  hours day/overnight/no-window).
- `tests/migrations.test.ts` updated (35 migrations, 49 permissions,
  new tables). Migration 035 applied on dev; down/up round-trip
  verified on `truckingops_test` (tables dropped and recreated,
  constraints restored).
- One real bug found and fixed by the tests: `fmtDate` used a
  locale-dependent format (`12/10/2026, 8:00:00 AM`) that differed
  from the Python mirror — dates now render in ISO form in both.

## Known limitations

- No live SMS or app delivery: SMS/app messages are recorded as
  logged, never delivered. Email is log-mode only.
- No driver reply channel: there is no inbound SMS/app path, so a
  reminder cannot be confirmed by the driver in-platform; escalation
  covers only creation-time failures (opt-out, no contact, quiet
  hours), not unanswered messages.
- Quiet hours are compared in UTC; the driver's local timezone is
  not stored yet.
- The down migration for 035 requires deleting `driver_message`
  approvals and `communication_failed` exceptions first (the CHECK
  constraints cannot be restored while rows of the new types exist)
  — same data-dependency as migration 034's down migration.
- Preferences PUT is a full replace; omitted fields reset to
  defaults.

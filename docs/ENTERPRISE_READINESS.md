# Enterprise Readiness (v1.7.0)

Advanced organization controls, enterprise permissions, advanced
audit capabilities, custom integration support, enterprise
onboarding, security documentation, and compliance readiness
assessments.

## Permissions

Enterprise features have their own permissions (66 total, up from
64): `enterprise:view` and `enterprise:manage`, both Owner-only.
Reads use `enterprise:view`; writes use `enterprise:manage`. All
writes are audited.

## Advanced organization controls

`GET /v1/enterprise/settings` and `PUT /v1/enterprise/settings`:

- `data_retention_days` — 30 to 2555, or null (unset).
- `session_timeout_minutes` — 15 to 1440, or null (unset).
- `require_mfa_for_roles` — roles for which MFA is required (a
  list of role names; empty means no enforcement is configured).
- `allowed_ip_ranges` — CIDR ranges; validated, stored as data, not
  enforced by the API (enforcement belongs at the edge, and the
  platform does not pretend otherwise).
- `custom_branding` — a free-form object for the tenant's branding.

A PUT only changes the fields it supplies; the rest are kept. The
settings are the organization's own — another tenant sees nothing.

## Advanced audit capabilities

The audit log is append-only and every important action writes to
it (see `docs/AUDIT.md` if present for the full action list).

- `GET /v1/enterprise/audit-logs?action=&actor_id=&subject_type=&from=&to=&limit=`
  — the tenant's own audit events, newest first, at most 200 rows.
- `GET /v1/enterprise/audit-logs/summary?days=` — total events,
  counts by action, and the most active actors for the window.

There is no delete or purge endpoint: an audit log you can rewrite
is not an audit log. Retention is a policy in enterprise settings,
not a delete button.

## Security posture

`GET /v1/enterprise/security-posture` reports measured facts about
the tenant: total active users, users without MFA (with emails), the
MFA-required roles, retention and session-timeout settings, audit
events in the last 30 days, open high-severity exceptions, custom
integrations never tested, and the latest compliance assessment per
framework. It never reports an asserted healthy — a tenant with no
audit events in 30 days says so in the number.

See `docs/SECURITY.md` for the platform's security posture
documentation: what is implemented, what is not, and the known
limitations.

## Custom integration support

`POST /v1/enterprise/custom-integrations`,
`GET /v1/enterprise/custom-integrations[/:id]`,
`DELETE /v1/enterprise/custom-integrations/:id`,
`POST /v1/enterprise/custom-integrations/:id/test`:

- A custom integration is a named connection to a customer system:
  `name`, `provider_key` (unique per organization, lowercase),
  `base_url` (http/https), `auth_type` (`none`, `api_key`, `bearer`,
  `basic`), and `secret_ref` — a reference to where the secret lives
  (for example `vault://custom/acme_tms/api_key`).
- The platform never stores a secret value for a custom
  integration. `secret_ref` is a pointer, not a credential.
- The test performs a real HTTP GET against the base URL (5-second
  timeout) and records `ok` / `failed` with the status code, the
  error, and the duration. A `2xx`/`3xx`/`4xx` response counts as
  reachable; a `5xx` or a transport failure does not. The recorded
  result is evidence of the test, not a guarantee the integration
  works end to end.

## Enterprise onboarding

`GET /v1/enterprise/onboarding-plan`,
`PUT /v1/enterprise/onboarding-plan`,
`PATCH /v1/enterprise/onboarding-plan/milestones/:key`:

- One plan per organization: `standard` or `enterprise`, an
  assigned success manager (a user in the organization), a kickoff
  date, and a target go-live date.
- An enterprise plan seeds six milestones: kickoff, data migration
  plan, integration setup, security review, user training, go-live.
  Each milestone is `pending`, `in_progress`, or `complete`, with an
  optional due date.
- This is the enterprise track; the nine-step customer onboarding
  checklist (migration 041) is unchanged and still applies.

## Compliance readiness assessments

`GET /v1/enterprise/compliance/frameworks`,
`POST /v1/enterprise/compliance/:framework/run`,
`GET /v1/enterprise/compliance[/:id]`,
`PATCH /v1/enterprise/compliance/:assessmentId/controls/:controlKey`:

- Frameworks: `soc2`, `iso27001`, `gdpr`, `hipaa`.
- Running an assessment computes each control from live platform
  data where possible: MFA coverage from the users table, audit
  events from the audit log, retention and session timeout from
  enterprise settings, RBAC from the role-permission grants.
- Controls that cannot be computed are marked honestly: `not_met`
  with a note when the platform has no tooling for the control
  (access reviews, incident response, data-subject requests, BAA),
  `not_assessed` when the control is a deployment or legal property
  the application cannot see (TLS, storage encryption, DPA,
  supplier review).
- Assessment status: `ready` only when every control is `met`;
  `gaps_found` when any control is `not_met` or `partial`;
  `in_progress` otherwise.
- A human can change a control with an attestation: a status and a
  required note. The control is then recorded as `source:
  attested`, with the attesting user and time — an attestation is
  not a computed fact, and the record says so.

**A readiness assessment is a checklist, not a certification, an
audit, or a claim of compliance.** Nothing in this version certifies
the platform or any customer against any framework.

## Security notes

- Every endpoint is tenant-scoped; settings, audit logs, plans,
  integrations, and assessments are invisible across tenants.
- Custom integrations hold no secrets; the connectivity test makes
  a real request and records the real outcome.
- The compliance module is distinct from the v0.8.1 carrier
  compliance module (`services/complianceService.ts`), which flags
  driver/document compliance issues. That module flags; this one
  assesses the platform's own readiness. Neither certifies anything.

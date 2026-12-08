# Security Posture (v1.7.0)

What the platform actually does about security, what it does not
do, and what is still missing. This document describes the
implementation as it is, not as it should be. Anything marked
"not verified" has not been tested in a live deployment.

## Authentication

- Email + password registration and login; passwords are hashed
  with bcrypt, 12 rounds (`src/services/tokenService.ts`).
- TOTP-based multi-factor authentication, optional per user. MFA can
  be required for roles through enterprise settings
  (`require_mfa_for_roles`); the requirement is a configuration
  value, and the readiness assessment measures actual MFA coverage
  rather than trusting the setting.
- Access tokens are short-lived JWTs (HS256 only); refresh tokens
  are rotating, and reuse revokes the whole token family. Account
  lockout after five consecutive failed password logins.
- Sessions: no server-side session store; token expiry is the
  session boundary. `session_timeout_minutes` in enterprise
  settings is a configuration value for customers to record their
  policy; the API does not enforce it as a sliding session timeout.

## Authorization

- Role-based access control, 66 permissions (v1.7.0), enforced per
  request by middleware. The Owner role holds every permission
  except the platform-admin ones; other roles hold subsets.
- Platform Admin is a separate role for platform operators; tenant
  endpoints never accept a Platform Admin token as a tenant token
  (a promoted admin's token is a Platform Admin token — tenant
  checks need a separate unpromoted org).
- Tenant scoping: the organization is resolved from the
  authenticated session only, never from a client-supplied
  parameter. A request body naming a different organization is
  rejected. Every tenant query filters by organization.

## Audit

- Every important action writes an append-only audit log row
  (organization, user, actor type, action, subject, details, IP).
  Audit writes never break the request they record: a failed audit
  insert is logged, not fatal.
- There is no delete or purge endpoint for audit logs.

## Data protection

- Customer secrets for custom integrations are never stored: only
  a reference (`secret_ref`) is kept. Other secrets (mail, Stripe,
  provider keys) are environment configuration, never in the
  repository. No `.env` file is committed.
- PII handling: the platform stores the data a carrier's operations
  need (names, emails, load and invoice data). There is no
  data-subject request workflow and no automated PII redaction.
  Deletion is per-record where the schema allows it; there is no
  tenant-wide erase endpoint.

## Transport and storage encryption

- TLS and storage encryption are deployment properties (reverse
  proxy / load balancer, database / disk). The application does not
  terminate TLS itself and cannot verify the deployment's TLS or
  disk encryption from inside the process. The readiness assessment
  marks those controls `not_assessed` for exactly this reason.
- Not verified: no live deployment has been penetration tested, and
  no TLS configuration has been reviewed in production.

## Availability and integrity

- Idempotency keys on mutating endpoints where implemented; the
  audit log and the migration history are the record of what
  happened, not a claim of what should have happened.
- Dead-letter jobs capture failed background work instead of
  dropping it; the managed-operations health check counts them per
  tenant.

## Known limitations (honest list)

- No penetration test, no external security audit, no bug-bounty
  program.
- No automated access reviews, incident-response runbooks, or
  data-subject request workflow in the platform.
- IP allow-listing (`allowed_ip_ranges`) is stored, not enforced by
  the API.
- Session timeout is a recorded policy, not an enforced sliding
  timeout.
- MFA is opt-in per user unless the tenant configures role
  requirements; the posture endpoint reports actual coverage.
- No secrets manager integration; provider secrets are environment
  configuration.

## Incident response

There is no automated incident response tooling. If a security
incident is suspected: revoke the affected tokens (refresh-token
reuse already revokes the family), suspend the affected users,
preserve the audit log, and treat the dead-letter and audit tables
as evidence. The readiness assessment records this gap under the
incident-response control rather than hiding it.

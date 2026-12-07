# Customer Onboarding — v0.9.0

A new customer is not "onboarded" because someone said so. The readiness
checklist is nine steps, and each step completes only when the platform
can verify it against live data in the tenant's own tables. Nothing is
marked done on a say-so.

## The nine steps

| Step | What must be true before it completes |
| ---- | -------------------------------------- |
| `registration` | The organisation exists. Complete from the moment the checklist is created. |
| `organization_setup` | The organisation profile carries a legal name and an MC or DOT number (`PATCH /v1/organizations/me`). |
| `fleet_setup` | At least one truck, trailer, or driver row exists. |
| `user_invitations` | At least one invitation was accepted, or a second active user is on the account. Skippable. |
| `integration_onboarding` | At least one integration is `connected`. Skippable. |
| `agent_configuration` | At least one `organization_agents` row exists. |
| `approval_policy_setup` | At least one `approval_policies` row exists. |
| `initial_data_sync` | At least one email sync run `completed`, or one accounting sync run `succeeded`. Skippable. |
| `readiness_review` | Every other step is `complete` or `skipped`. Only this step closes the checklist and flips `organizations.onboarding_status` to `complete`. |

Skippable steps (`user_invitations`, `integration_onboarding`,
`initial_data_sync`) can be skipped with a note; a skipped step counts
as done for the readiness review. A step that is already complete or
skipped refuses further moves (409). An unknown step is a 400; a step
whose live check fails is a 409 with the reason named.

## API

- `GET /v1/onboarding/checklist` — creates the checklist on first read
  (nine items, `registration` already complete) and returns it with its
  items. `onboarding:view`.
- `POST /v1/onboarding/checklist/steps/:step/complete` — runs the live
  check and completes the step. `onboarding:manage`.
- `POST /v1/onboarding/checklist/steps/:step/skip` — skips a skippable
  step. `onboarding:manage`.
- `POST /v1/onboarding/invitations` — creates an invitation and returns
  the token once. `onboarding:manage`.
- `GET /v1/onboarding/invitations` — lists invitations (never the
  token). `onboarding:view`.
- `POST /v1/onboarding/invitations/:id/revoke` — revokes a pending
  invitation. `onboarding:manage`.
- `POST /v1/onboarding/invitations/accept` — unauthenticated; the token
  is the credential. Creates the user (status `active`,
  `email_verified_at` set — the token proves inbox control) and marks
  the invitation accepted.

## Invitations

The token is a 64-hex-character random value, stored as a SHA-256 hash
(never the raw token) and expiring after 7 days. Accepting an expired
invitation marks it `expired` and refuses with 409; an unknown token is
404; a revoked or already-accepted invitation is 409. One pending
invitation per email per organisation; inviting an existing user is
409; `Platform Admin` cannot be invited into a customer organisation.
The invitation email goes through the log-mode mailer: logged, never
sent — no mail provider is wired.

## Permissions

- `onboarding:view` — Owner, Dispatcher, Office/AR Clerk, Safety.
- `onboarding:manage` — Owner only.

## Web

`/onboarding` (portal): checklist with Complete / Skip actions,
invitation form, invitation list with the one-time token shown at
creation. Linked from the portal navigation.

## What is not done

- No invitation email is actually sent (log-mode only); a real mail
  provider is Aqib-only work.
- No automated onboarding emails or reminders; steps are completed by
  a human working through the checklist.
- No self-serve signup flow on the marketing site: registration is
  still the existing `POST /v1/auth/register` endpoint, and the
  checklist is created on first read.

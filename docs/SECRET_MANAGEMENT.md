# Secret Management (v0.9.9)

How secrets are stored, who may see them, how they rotate, and what
breaks if one is lost. Nothing in this document is a secret itself:
values live in environment variables, never in the repo. The CI
secrets scan (`.github/workflows/ci.yml`, `secrets-scan` job) greps
application code, config, docs, and workflows for committed
`key/secret/password/token` assignments and fails the build on a
match.

## Inventory

All names are from `apps/api/src/config.ts` (Zod-validated at
startup; the process refuses to start on an invalid config).

| Secret | Required | What it protects |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection (production: managed Postgres) |
| `JWT_SECRET` | Yes (min 16 chars) | Access/refresh token signing (HS256) |
| `ENCRYPTION_KEY` | Yes (min 16 chars) | AES-256-GCM field encryption for stored OAuth tokens |
| `REDIS_URL` | No (defaults to `redis://localhost:6379`) | BullMQ queue connection |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | Only with `STORAGE_BACKEND=s3` | Object storage credentials |
| `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET` | Only for live QuickBooks | QuickBooks OAuth app |
| `MOTIVE_CLIENT_ID` / `MOTIVE_CLIENT_SECRET` | Only for live Motive OAuth | Motive OAuth app (Samsara uses a per-tenant API token stored encrypted, not an env secret) |
| `SENTRY_DSN` | No | Error tracking — **not wired into any code yet** (config only). Wiring Sentry is future work, not a secret-handling gap. |
| `AGENTS_BASE_URL` | No | Python agents service URL |

Non-secret configuration that must still change per environment:
`NODE_ENV`, `PORT`, `EMAIL_MODE` (`log` in dev — production needs
`log` until a real mail provider is chosen; `smtp` with
credentials is a separate, Aqib-only decision), `QBO_REDIRECT_URI`
and `MOTIVE_REDIRECT_URI` (default to `localhost:3001` — must be
the production origin before any live OAuth flow),
`QBO_API_BASE_URL` (defaults to the Intuit sandbox — production
needs the production endpoint plus a production app review),
`STORAGE_BACKEND` (`local` in dev; production needs `s3` or a
managed equivalent), `MALWARE_SCANNER` (defaults to `none` —
documents stay quarantined; production needs `clamav`).

## Rules

1. **Environment variables only.** No secret in the repo, in a
   Dockerfile, in a compose file (the dev compose file carries
   `dev-only` values for local use — never reuse them), in a
   ticket, or in a chat message.
2. **Least privilege.** The production database role must not be
   a superuser; the app role needs `CREATEDB` only if it runs its
   own scratch databases (it does not — `backup-verify.sh` is an
   operator tool). S3 credentials get a bucket-scoped policy, not
   account-wide keys.
3. **Separate secrets per environment.** Dev, staging, and
   production never share `JWT_SECRET`, `ENCRYPTION_KEY`, or
   database credentials. The CI values (`ci-only-…`) are test
   data, not real secrets.
4. **Rotation is a planned operation, not an edit.** See below.

## Rotation

| Secret | Procedure | Effect |
| --- | --- | --- |
| `JWT_SECRET` | Generate a new value; deploy it; restart the API. | All access tokens (15 min) and refresh tokens (7 days) signed with the old secret stop verifying. Every user must log in again. No data loss. |
| `ENCRYPTION_KEY` | **Do not rotate casually.** There is no re-encryption job. Rotating the key makes every stored OAuth token (QuickBooks, Motive) undecryptable — each connected customer must reconnect that provider. If rotation is ever required (suspected compromise), the runbook is: rotate, deploy, and treat every provider connection as broken until the customer reconnects. A re-encryption migration is future work. | Provider reconnections required. |
| `DATABASE_URL` (password) | Rotate at the database, update the env var, restart the API. | Brief downtime at restart. No data loss. |
| Provider client secrets (QBO/Motive) | Rotate at the provider console, update the env var, restart. | No effect on already-stored tokens; only new OAuth flows use the new secret. |

## If a secret leaks

1. Rotate it immediately (table above) — do not wait for the
   next deploy window.
2. For `ENCRYPTION_KEY`: assume stored provider tokens are
   exposed only if the attacker also had database access; the
   tokens are encrypted at rest, so a key-only leak without
   database access does not expose them. Still rotate, and
   notify affected customers if database access is suspected.
3. For `JWT_SECRET`: rotation logs everyone out; that is the
   intended response.
4. Check the audit log for use of the leaked credential
   (`auth.login`, provider sync runs) and record the incident.

## What is Aqib-only

- Choosing and provisioning the production secret store
  (host env vars, or a manager such as AWS Secrets Manager /
  Doppler / 1Password — the app reads plain env vars, so any
  store that can inject them works).
- Creating the production values (`JWT_SECRET`,
  `ENCRYPTION_KEY`, database password, S3 keys, provider
  client secrets).
- The production Stripe keys (the billing adapter is
  mock-only; `STRIPE_MODE` fails startup on any other value).

# Secrets Management (v0.2.5)

## Rules

- No secret is ever committed. `.env` is gitignored; `.env.example`
  holds only placeholder values. CI scans every pull request for
  secret-shaped values.
- Production secrets live in the secrets manager (AWS Secrets Manager in
  the deployment guide). They are never placed in a local `.env`.
- Development secrets in `.env` are marked `dev-only` and must be rotated
  before any shared deployment.
- Integration credentials (OAuth tokens) are encrypted at rest in
  `integration_credentials` and are never readable by another tenant's
  session. The encryption key comes from the secrets manager, never from
  the repository.

## Local development

| Secret                            | Where it lives                      | Notes                                      |
| --------------------------------- | ----------------------------------- | ------------------------------------------ |
| `DATABASE_URL` password           | `.env` (gitignored)                 | Local `truckingops` role, development only |
| `JWT_SECRET`                      | `.env` (gitignored)                 | Development-only; rotate before shared use |
| `ENCRYPTION_KEY`                  | `.env` (gitignored)                 | Development-only; rotate before shared use |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | `.env.example` shows MinIO defaults | Local MinIO only                           |

## Rotation

- If a secret is ever committed, rotate it immediately and rewrite the
  history; deleting the file is not enough.
- JWT secret rotation invalidates all sessions; users sign in again.
- OAuth refresh tokens are rotated by the integration layer when the
  provider returns a new one (Phase 3).

## CI

GitHub Actions secrets hold only CI values (`JWT_SECRET`,
`ENCRYPTION_KEY` are CI-only placeholders in `ci.yml`). No production
secret is stored in GitHub in Phase 1.

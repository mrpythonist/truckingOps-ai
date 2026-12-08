# Development Guide

Status: **Phase 1 implemented 2026-12-04. The setup steps below were executed on this VM and work from a clean checkout, with the Docker exception noted.**

## 1. What you need

| Requirement               | Version     | Status on this VM (2026-12-04)                                                                                                                                                      |
| ------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js                   | 24 LTS      | Present: v24.22.1                                                                                                                                                                   |
| Python                    | 3.12        | Present: 3.12.3                                                                                                                                                                     |
| PostgreSQL                | 16 or later | Installed natively: 16.15 (`psql` on PATH)                                                                                                                                          |
| Redis                     | 7 or later  | Installed natively: 7.0.15 (`redis-cli` on PATH)                                                                                                                                    |
| Docker and Docker Compose | Current     | **Not installed.** `docker compose` is documented in `infra/docker/docker-compose.yml` but has not been run on this VM. Native PostgreSQL/Redis are the documented equivalent here. |
| Git                       | Current     | Present                                                                                                                                                                             |

Install commands, service start, and low-memory tuning:

```bash
# PostgreSQL 16 and Redis 7 (Ubuntu; Docker Compose in infra/docker is the alternative)
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql-16 redis-server

# Start
pg_ctlcluster 16 main start
redis-server /etc/redis/redis.conf

# Low-memory tuning (small VMs): PostgreSQL shared_buffers 64MB, Redis maxmemory 64mb
# with maxmemory-policy noeviction (BullMQ requires noeviction; allkeys-lru can evict queued jobs).
```

## 2. Repository layout (planned)

```
truckingops-ai/
  apps/
    web/                 # Next.js frontend
    api/                 # Node.js / TypeScript REST API
    agents/              # Python LangGraph agent service
  packages/
    shared/              # Shared types, validation schemas, constants
  infra/
    docker/              # Docker Compose for local dev, Dockerfiles
    terraform/           # AWS infrastructure (planned, Phase 7)
  db/
    migrations/          # PostgreSQL migrations (planned, Phase 1)
  docs/                  # Working docs and checklists
  tests/
    fixtures/            # Synthetic test documents, clearly marked as test data
```

## 3. Local setup (verified 2026-12-04)

1. Clone the repository.
2. Copy `.env.example` to `.env` and fill in local values. Never commit `.env`. Never use production credentials locally.
3. Start the infrastructure. On this VM (no Docker): `pg_ctlcluster 16 main start` and `redis-server /etc/redis/redis.conf`; verify with `pg_isready -h 127.0.0.1 -p 5432` and `redis-cli PING`. On a machine with Docker: `docker compose -f infra/docker/docker-compose.yml up -d` (PostgreSQL, Redis, and MinIO). The compose file has not been run yet.
4. Install dependencies: `npm install` at the repository root (workspaces) and `pip install -r apps/agents/requirements.txt` (preferably in a virtual environment: `python3 -m venv apps/agents/.venv`).
5. Run migrations: `npm run db:migrate --workspace=@truckingops/api`. Verify the seed: `npm run db:seed --workspace=@truckingops/api` (roles, permissions, agents, workflows only; no demo loads, brokers, or invoices are seeded).
6. Start the services: `npm run dev --workspace=@truckingops/api` (API on :3001), `npm run dev --workspace=@truckingops/web` (web app on :3000), and `uvicorn main:app --port 3002` from `apps/agents` (agent service).
7. Verify: `curl http://localhost:3001/health` (postgres ok, redis ok), `curl http://localhost:3002/health`, the web app loads on :3000, and `npm run test --workspace=@truckingops/api` passes (27 tests).

If any step fails, fix the step and update this guide in the same change. A setup guide that does not work is a bug.

## 4. Environment variables (planned)

Required variables are listed in `.env.example` when it is created in Phase 1. The planned set includes:

- `DATABASE_URL` (PostgreSQL connection string, local only)
- `REDIS_URL`
- `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` (local MinIO in development)
- `JWT_SECRET` (development-only value; production uses the secrets manager)
- `ENCRYPTION_KEY` (token encryption; development-only value)
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (Gmail; development values only, never production)
- `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` (Outlook)
- `INTUIT_CLIENT_ID`, `INTUIT_CLIENT_SECRET` (QuickBooks Online)
- `SAMSARA_API_TOKEN` (development sandbox only)
- `MOTIVE_CLIENT_ID`, `MOTIVE_CLIENT_SECRET` (development sandbox only)
- `LLM_API_KEY` (provider key; development only)
- `SENTRY_DSN` (optional in development)

No production credential is ever placed in a local `.env` file.

## 5. Conventions

- **TypeScript everywhere in Node.** Strict mode on. No `any` without a comment explaining why. Shared types live in `packages/shared` and are imported by both the API and the web app.
- **Python:** type hints on all public functions, Pydantic models for structured outputs, `ruff` for linting and formatting. Python code lives in `apps/agents` only.
- **Naming:** files in kebab-case, database tables in snake_case plural, API routes in kebab-case plural. No abbreviations that are not already domain terms (BOL, POD, MC, DOT, ELD, HOS are domain terms).
- **No em dashes in user-facing copy or documentation.** Plain professional writing.
- **Commits:** small, focused, with a message that states what changed and why. Reference the phase and the checklist item where relevant (for example, "Phase 1: add loads migration (checklist 2.3)").
- **Branching:** `main` is always deployable. Feature work happens on short-lived branches named `phase-<n>/<short-description>` (for example, `phase-1/loads-migration`). Merges go through a pull request with at least one review. Direct pushes to `main` are not allowed once the repository has collaborators.
- **No secrets in commits.** A pre-commit hook or CI check rejects files matching secret patterns. If a secret is ever committed, rotate it immediately and rewrite the history; do not just delete the file.
- **Preserve unrelated work.** Do not delete working functionality without justification. Do not replace a real implementation with a mock response.

## 6. Testing expectations

- Every important workflow has tests. See [TESTING_GUIDE.md](TESTING_GUIDE.md).
- Run the relevant test suite before opening a pull request. CI runs the full suite; a failing CI blocks the merge.
- Tests use synthetic data only. Test fixtures are clearly marked as test data. No real broker, driver, or customer data is ever used in tests.
- Do not claim a feature works because it compiles. It works when its tests pass on PostgreSQL, against the real queue, with the real storage, end to end.

## 7. Running the services

| Service          | Command                                                                       | Port |
| ---------------- | ----------------------------------------------------------------------------- | ---- |
| Web app          | `npm run dev --workspace=@truckingops/web`                                    | 3000 |
| API              | `npm run dev --workspace=@truckingops/api`                                    | 3001 |
| Agent service    | `uvicorn main:app --port 3002` (from `apps/agents`, in a virtual environment) | 3002 |
| PostgreSQL       | Native service (this VM) or Docker Compose                                    | 5432 |
| Redis            | Native service (this VM) or Docker Compose                                    | 6379 |
| MinIO (local S3) | Docker Compose only (not provisioned on this VM)                              | 9000 |

## 8. Troubleshooting (found during Phase 1)

- **Express 4 swallows errors from async route handlers.** A thrown `ApiError` becomes an unhandled rejection and crashes the server (or hangs the request in tests). Fixed with `express-async-errors`, imported once in `apps/api/src/app.ts`. Every async handler is covered by it; do not remove the import.
- **Router-level middleware runs before per-route `requireAuth`.** Tenant resolution and idempotency need `req.user`, which only exists after authentication. Both now run inside each protected router (`router.use(requireAuth, tenantContext, idempotency)`), not at the `/v1` router level.
- **BullMQ must not share the application's Redis client.** It needs its own connection with `maxRetriesPerRequest: null`; sharing left the client blocked and hung test shutdown. See `apps/api/src/services/queue.ts`.
- **Redis eviction policy must be `noeviction` for BullMQ.** The VM default was `allkeys-lru`, which can evict job data. Fixed with `CONFIG SET maxmemory-policy noeviction` + `CONFIG REWRITE`.
- **npm does not support the `workspace:` protocol.** Workspace dependencies use `"*"` (pnpm uses `workspace:*`).
- **ESLint 8 only lints `.js` by default.** TypeScript lint scripts need `--ext .ts`.
- **Vitest setup files load `.env` before test files import the app.** Config is read at import time, so the setup file must parse `.env` before any static import of application code; it uses a dynamic import for the migration runner.
- **Services do not auto-start after a VM reboot.** Re-run `pg_ctlcluster 16 main start` and `redis-server /etc/redis/redis.conf` (see the service setup in §1 above).

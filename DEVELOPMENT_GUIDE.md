# Development Guide

Status: **Planned, Phase 0. No development environment exists yet.** This guide describes what Phase 1 will need. Anything described as a step to run has not been run. Where the current VM differs from the planned environment, that is stated explicitly.

## 1. What you need (planned)

| Requirement | Version | Status on this VM (2026-12-03) |
|---|---|---|
| Node.js | 24 LTS | Present: v24.22.1 |
| Python | 3.12 | Present: 3.12.3 |
| PostgreSQL | 16 or later | **Not installed.** `psql` is not available on this VM. |
| Redis | 7 or later | **Not installed.** `redis-cli` is not available on this VM. |
| Docker and Docker Compose | Current | **Not installed.** `docker` is not available on this VM. |
| Git | Current | Present (verify in the working environment). |

The absence of Docker, PostgreSQL, and Redis on this VM is a Phase 1 setup task, not a reason to skip the database. Options, in order of preference: install Docker on the development machine and run PostgreSQL and Redis as containers; install PostgreSQL and Redis natively; or use a hosted development database. Do not build Phase 1 against SQLite as a substitute and then claim PostgreSQL compatibility. The schema in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) is PostgreSQL-specific (UUIDs, enums, JSONB, `CITEXT`) and must be tested on PostgreSQL.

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

## 3. Local setup (planned steps, not yet executed)

1. Clone the repository.
2. Copy `.env.example` to `.env` and fill in local values. Never commit `.env`. Never use production credentials locally.
3. Start the infrastructure: `docker compose -f infra/docker/docker-compose.yml up -d` (PostgreSQL, Redis, and a local S3-compatible store such as MinIO).
4. Install dependencies: `npm install` at the repository root (workspaces) and `pip install -r apps/agents/requirements.txt` (preferably in a virtual environment).
5. Run migrations: `npm run db:migrate` (or the equivalent script defined in Phase 1).
6. Seed development data: roles, permissions, agents, and workflows only. No demo loads, brokers, or invoices are seeded by default; test fixtures are loaded explicitly by the test suite.
7. Start the services: `npm run dev` for the API and web app, and the agent service entrypoint for the Python service.
8. Verify: the health endpoint responds, the web app loads, and the test suite passes.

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

## 7. Running the services (planned)

| Service | Command (planned) | Port (planned) |
|---|---|---|
| Web app | `npm run dev --workspace=apps/web` | 3000 |
| API | `npm run dev --workspace=apps/api` | 3001 |
| Agent service | `python -m apps.agents.main` (from the repository root, in a virtual environment) | 3002 |
| PostgreSQL | Docker Compose | 5432 |
| Redis | Docker Compose | 6379 |
| MinIO (local S3) | Docker Compose | 9000 |

Ports and commands are provisional and will be corrected in Phase 1 when the services exist.

## 8. Troubleshooting (to be filled in during Phase 1)

This section is intentionally short. As real setup problems are found and fixed in Phase 1, record the symptom, the cause, and the fix here. Do not invent troubleshooting entries before the problems have occurred.

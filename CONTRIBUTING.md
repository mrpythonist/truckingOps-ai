# Contributing to TruckingOps AI

Thanks for considering a contribution. This project is an agentic operations platform for US trucking carriers, and contributions that make it more correct, more reliable, or easier to run are welcome.

## Getting started

1. Fork the repository and clone your fork.
2. Read the [README](README.md) and [docs/DEVELOPMENT_GUIDE.md](docs/DEVELOPMENT_GUIDE.md) for setup.
3. Copy `.env.example` to `.env` and fill in local values. Never commit `.env`.
4. Run the tests before you change anything, so you know your baseline is green:
   - `npm run test:api` for the API suite
   - `npm test` for all workspaces
   - `pytest` from `apps/agents` for the agent service

## Workflow

- Create a branch from `main` with a short descriptive name, for example `fix/invoice-rounding` or `feat/driver-sms-opt-in`.
- Keep each pull request focused on one change. If a fix and a refactor are both in your diff, split them.
- Write a clear PR description: what changed, why, and how you verified it. The PR template asks for this.
- Do not open a PR that changes generated files, vendored dependencies, or the local `.env`.

## Code standards

- TypeScript: strict mode, no `any` without a comment explaining why. Run `npm run typecheck` in the workspace you touched.
- Python: ruff with line length 100. Run `ruff check apps/agents` before pushing.
- Follow [docs/CODING_STANDARDS.md](docs/CODING_STANDARDS.md).
- Every database change needs a migration in `db/migrations/`, with both an up and a down file, and the migration must round-trip (down then up) on the test database.

## Tests

- Every bug fix needs a test that fails without the fix and passes with it.
- Every new endpoint needs tests for the happy path, the validation failure, the 401 unauthenticated case, and the 403 wrong-role case.
- Every important agent action must stay traceable: executions are recorded, and sensitive actions stay behind a human approval gate. Do not add an agent action that approves financial, dispatch, or contractual work on its own.
- Do not weaken a test to make it pass. If a test is wrong, fix the test and say so in the PR.

## Honesty rules

These are non-negotiable for this project:

- Never fake an integration, a customer, a metric, or a successful operation. If a provider is not connected, the code must refuse honestly, not pretend.
- Never invent customer interviews, pilot commitments, revenue, or willingness to pay.
- Use synthetic data only in clearly marked dev and test contexts.
- Do not add fake customers, testimonials, statistics, or claimed results to the website or docs.
- Do not claim a Docker build, a live migration, or a live integration test passed unless it actually ran.

## Documentation

- Update the docs in `docs/` when your change affects setup, an endpoint, a migration, or an operator workflow.
- Keep public-facing copy plain and human. No marketing superlatives, no invented numbers.

## Reporting security issues

Do not open a public issue for a security problem. See [SECURITY.md](SECURITY.md) for how to report it.

## Code of Conduct

By participating in this project you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

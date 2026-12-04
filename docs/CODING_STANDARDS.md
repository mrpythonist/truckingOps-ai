# Coding Standards (v0.2.0)

## TypeScript (API and web)

- Strict mode on. No `any` without a comment explaining why.
- Files in kebab-case. Database tables in snake_case plural. API routes in kebab-case plural.
- Shared types live in `packages/shared` and are imported by both the API and the web app.
- Money is always integer minor units (cents) plus a currency code, never floating point.
- Every tenant-owned row carries `organization_id`. Every query from the API includes the tenant filter; use the shared tenant helper, never a raw query without it.
- No abbreviations that are not already domain terms (BOL, POD, MC, DOT, ELD, HOS are domain terms).
- No em dashes in user-facing copy or documentation. Plain professional writing.

## Python (agent service)

- Type hints on all public functions. Pydantic models for structured outputs.
- `ruff` for linting and formatting. Python code lives in `apps/agents` only.
- Agents call LLMs through the model abstraction layer only (`apps/agents/models.py`). No agent hardcodes a provider.

## Tests

- Every important workflow has tests. A feature is not complete because it compiles; it is complete when its tests pass on PostgreSQL, against the real queue, with the real storage, end to end.
- Tests use synthetic data only, clearly marked as test data. No real broker, driver, or customer data is ever used in tests.
- Run the relevant test suite before opening a pull request. CI runs the full suite; a failing CI blocks the merge.

## Formatting and linting

- Prettier for TypeScript/JavaScript/JSON/Markdown: `npm run format` (check) and `npm run format:write` (fix).
- ESLint for the API: `npm run lint --workspace=@truckingops/api`.
- Ruff for Python: `ruff check apps/agents` and `ruff format apps/agents`.

## Commits

- Small, focused, with a message that states what changed and why. Reference the phase and the checklist item where relevant (for example, "Phase 1: add loads migration (checklist 2.3)").

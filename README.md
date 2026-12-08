# TruckingOps AI

Agentic operations for US trucking carriers with 10 to 50 trucks. The platform takes the repetitive back-office work, load intake, document collection, invoicing, payment follow-up, dispatch coordination, and turns it into draft work that a human reviews and approves. It never approves a financial, dispatch, or contractual action on its own.

The first product is load-to-invoice automation: a broker email arrives, the rate confirmation is parsed, a draft load is created, documents are collected and matched, an invoice draft is prepared, and payment is tracked. Every step is traceable, and every sensitive step waits for a human.

## Status

**Version 2.0.0. Built and verified locally. Not yet in production.**

The full platform is implemented: API 534/534 tests, agent service 150/150 tests, shared package 3/3 tests, 59 migrations that apply cleanly from scratch. What is not done is the business side: no pilot customer, no paying customers, no measured unit economics, and no live integrations. Email is log-only, billing uses a mock Stripe adapter, and no live Gmail, QuickBooks, Samsara, or Motive account is connected. The production launch gate is NO-GO until those are resolved. See [SECURITY.md](SECURITY.md) and [CHANGELOG.md](CHANGELOG.md) for the current state.

## Who this is for

Carriers with roughly 10 to 50 trucks, where the back office is an operations manager plus a dispatcher and a billing clerk. The platform is sold into the back office, not to dispatch alone and not to owner-operators with a handful of trucks.

## How it works

Eight agents do the work, each with a defined job and an approval gate:

| Agent | Job |
| --- | --- |
| A. Load Intake | Classify broker email, extract rate confirmation fields, create a draft load |
| B. Document Management | Collect, classify, and match BOL/POD documents to loads |
| C. Invoice Automation | Verify rates, check readiness, generate invoice drafts |
| D. Tracking and Dispatch | Track loads, coordinate dispatch, keep brokers and drivers informed |
| E. Payment Follow-up | Chase overdue invoices and record payments |
| F. Compliance Monitoring | Flag compliance issues (flag-only, it never certifies compliance) |
| G. Operations Intelligence | Answer operational questions from real data |
| H. Coordination | Route work between agents and keep executions traceable |

Extraction is deterministic and rules-based. No LLM call is made for load intake, document extraction, or invoice generation, so there is no per-document model cost. The platform never invents missing information, shipment status, document contents, payment status, or business records. When data is missing, the draft says so.

## Tech stack

- **Web:** Next.js, React, TypeScript, Tailwind CSS
- **API:** Node.js, TypeScript, Express, PostgreSQL, Redis with BullMQ
- **Agents:** Python, FastAPI, LangGraph
- **Storage:** Local disk or S3-compatible object storage
- **Infra:** Docker and Docker Compose files, AWS-oriented deployment docs

## Repository layout

```
apps/api        Node.js/TypeScript REST API
apps/web        Next.js customer portal and dashboard
apps/agents     Python FastAPI/LangGraph agent service
packages/shared Shared TypeScript types and helpers
db/migrations   PostgreSQL migrations 001-059 (up and down)
docs/           Product and engineering documentation
infra/docker    Dockerfiles and Docker Compose
tests/fixtures  Synthetic fixtures for extraction and document tests
```

## Quickstart

Prerequisites: Node.js 24+, Python 3.12+, PostgreSQL 16, Redis 7. Docker Compose is an alternative for the services.

```bash
git clone https://github.com/mrpythonist/truckingOps-ai.git
cd truckingOps-ai
cp .env.example .env   # fill in local values; never commit .env
npm install

# Database
npm run db:migrate
npm run db:seed

# API (http://localhost:3001)
npm run dev

# Web (http://localhost:3000)
npm run dev:web

# Agent service
cd apps/agents
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload
```

Docker Compose files are in `infra/docker/`. They are written but have not been verified with a local `docker build` in this environment.

## Configuration

Copy `.env.example` to `.env`. The important switches:

- `STORAGE_BACKEND`: `local` (default) or `s3` for S3-compatible storage.
- `MALWARE_SCANNER`: `none` (default), `clamav`, or `stub` (test-only). With no scanner configured, uploads stay quarantined and are never processed. Documents are never falsely marked clean.
- `EMAIL_MODE`: `log` (default). No mail provider is wired, so email is log-only.
- Billing uses a mock Stripe adapter. No live charge is ever made. Real Stripe keys are required before any real billing.
- Gmail, Outlook, QuickBooks, Samsara, and Motive credentials are all optional. With none configured, the connect and sync paths refuse honestly instead of pretending to work.

## Documentation

- [docs/DEVELOPMENT_GUIDE.md](docs/DEVELOPMENT_GUIDE.md) — local setup, scripts, and conventions
- [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md) — API reference
- [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) — schema and migrations
- [docs/PROJECT_ARCHITECTURE.md](docs/PROJECT_ARCHITECTURE.md) — architecture and module map
- [docs/INTEGRATION_GUIDE.md](docs/INTEGRATION_GUIDE.md) — Gmail, QuickBooks, Samsara, Motive
- [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) — deployment and operations
- [docs/TESTING_GUIDE.md](docs/TESTING_GUIDE.md) — how tests are organized
- [docs/OPERATIONAL_RUNBOOKS.md](docs/OPERATIONAL_RUNBOOKS.md) — runbooks for on-call work
- [docs/SECURITY.md](docs/SECURITY.md) — security model and audit notes

## Tests

```bash
npm run test:api   # API suite (vitest)
npm test           # all workspaces
```

Current results on a local run: API 534/534, agents 150/150 (pytest), shared 3/3. Every database change ships with a migration, and migrations are round-trip tested down and up. Test data is synthetic and clearly marked as such.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it covers setup, the branch and PR workflow, test requirements, and what not to fake. By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

See [SECURITY.md](SECURITY.md) for the security model, the self-audit record, and how to report a vulnerability. Do not open a public issue for a security problem.

## License

MIT. See [LICENSE](LICENSE).

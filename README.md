# TruckingOps AI

**Your AI-powered trucking operations workforce. Automate repetitive back-office operations without replacing your existing TMS.**

TruckingOps AI is an Agentic-as-a-Service (GaaS) platform for US-based trucking carriers. It connects to the systems a carrier already uses, email, accounting, telematics, and delegates repetitive operational work to specialized AI agents that execute real workflows, with human approval at every sensitive step.

This is not a generic chatbot, not a simple AI wrapper, and not a conventional SaaS dashboard. The product is completed operational work: a load intake that becomes a draft load, a document packet that becomes a draft invoice, an overdue invoice that becomes a prepared follow-up. Every operation is traceable, every sensitive action is approved by a human, and the platform never invents missing information, shipment status, document contents, payment status, or business records.

## Status

**Phase 1 COMPLETE (built and verified locally, not yet pushed). Version 0.2.5, dated 2026-12-04.**

Phase 1 (v0.2.0–v0.2.5) is built and verified on this machine: the monorepo exists, all 10 migrations run on real PostgreSQL 16, authentication with MFA and RBAC works, tenant isolation is enforced and tested, the API, web dashboard, and agent-service skeleton run, and CI is configured. 27 API tests, 3 shared-package tests, and 3 agent-service tests pass. Nothing is pushed to GitHub yet: the push gate holds, and Aqib reviews and approves the push himself.

Phase 0 remains PARTIAL: v0.1.1 Customer Discovery and v0.1.2 Problem Validation are blocked on customer interviews (0 conducted — an Aqib-only step). On 2026-12-04 Aqib explicitly accepted the unvalidated-problem risk and authorized Phase 1 to proceed anyway; the validation debt stays open and is to be closed by real interviews or a paid pilot, never by invented data. No integration is live and no deployment exists. See [PROJECT_STATUS.md](PROJECT_STATUS.md) for the full current state and [ROADMAP.md](ROADMAP.md) for what comes next.

## Who this is for

The first customer is a US carrier operating approximately 10 to 50 trucks. The primary persona is the **back-office / operations manager** at such a carrier, in practice often the owner plus one dispatcher and one accounts-receivable / billing clerk. This is the person who owns the billing queue, chases missing PODs, approves invoice drafts, and checks the aging report weekly. Success for them is simple: same-day invoicing after the POD lands, zero invoice rejections for missing or mismatched documents, and accounts-receivable days visible per load.

Owner-operators with 1 to 5 trucks are a secondary, land-and-expand persona, not the Phase 0 buyer. Pure dispatchers own trucks and drivers, not invoicing. The product is sold into the back office: dispatch, admin/invoicing, and safety/compliance as distinct roles with distinct permissions.

## First product: Load-to-Invoice Automation

The first production-ready product automates the workflow from receiving a broker's load confirmation to preparing an invoice. The workflow:

1. Receive a load confirmation through connected email.
2. Extract information from email content and attachments.
3. Parse the rate confirmation document.
4. Extract structured load information.
5. Validate required fields.
6. Detect duplicate loads.
7. Match relevant customer, broker, driver, and equipment records.
8. Create a draft load record.
9. Request human approval.
10. Monitor load status using available authorized data.
11. Collect BOL and POD documents.
12. Match documents to the correct load.
13. Identify missing information and discrepancies.
14. Prepare invoice drafts.
15. Compare invoice values against approved rate confirmations.
16. Request human approval.
17. Submit invoices through supported integrations.
18. Track submission and payment status where supported.
19. Generate operational reports.

When information is unavailable or uncertain, the platform creates an exception and requests human review. It never fills gaps with guesses.

## Business model

Three stages, built in order. Stage 1 only is in scope for the first release.

- **Stage 1: Managed Agent Service.** Managed AI-powered operational workflows, configured per customer, supervised execution, approval for sensitive actions, measured time savings.
- **Stage 2: Agentic Operations Platform.** Standardized agent deployment, configurable workflows, multiple integrations, customer-level agent controls, automated onboarding and monitoring.
- **Stage 3: Intelligent Trucking Operations Infrastructure.** Expanded agent capabilities, more TMS providers, advanced orchestration, operational intelligence, gradually increasing autonomy within customer-approved permissions.

Pricing hypotheses for Stage 1 (experimental, not guaranteed market rates): Starter $199/month, Growth $499/month, Professional $999/month, Enterprise custom. Onboarding fees, usage-based pricing, and managed human-supervision services are supported in the model. See [ROADMAP.md](ROADMAP.md) and [PROJECT_ARCHITECTURE.md](PROJECT_ARCHITECTURE.md).

## The agents

Eight specialized agents, each with defined responsibilities, tools, and approval gates. Full specifications are in [AGENT_SPECIFICATIONS.md](AGENT_SPECIFICATIONS.md).

| Agent                      | Job                                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Load Intake             | Monitor email, identify load messages, parse rate confirmations, validate, detect duplicates, create draft loads                                                                        |
| B. Document Management     | Process rate confirmations, BOLs, PODs, invoices; extract structured data; match to loads; detect discrepancies                                                                         |
| C. Load Tracking           | Retrieve authorized tracking data, monitor pickup/delivery, detect delays, flag missing check-ins                                                                                       |
| D. Broker Communication    | Monitor broker communications, retrieve load information, prepare responses, send only approved communications                                                                          |
| E. Invoice Automation      | Identify completed loads, verify documentation, match invoices to approved rate confirmations, prepare draft invoices                                                                   |
| F. Payment Follow-up       | Monitor invoice status, identify overdue invoices, prepare follow-ups, escalate disputes, produce AR reports                                                                            |
| G. Compliance Monitoring   | Monitor document expiry, flag incomplete records, prepare audit packages. Flag only: never certify compliance, never declare HOS compliance, never clear a driver or truck for dispatch |
| H. Operations Intelligence | Daily operational summaries, completed-load analysis, outstanding invoices, missing PODs, delayed shipments, unresolved exceptions                                                      |

## Technical stack

| Layer          | Choice                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------ |
| Frontend       | Next.js, React, TypeScript, Tailwind CSS                                                   |
| Main backend   | Node.js, TypeScript, REST APIs                                                             |
| AI and agents  | Python, LangGraph, structured LLM outputs, tool calling, human-in-the-loop                 |
| Data           | PostgreSQL, pgvector where semantically relevant, Redis, BullMQ                            |
| Storage        | AWS S3-compatible object storage                                                           |
| Infrastructure | Docker, AWS deployment architecture                                                        |
| Monitoring     | Sentry, OpenTelemetry, structured logs, agent execution tracing, cost and usage monitoring |

Architecture: a modular monolith first. No unnecessary microservices. See [PROJECT_ARCHITECTURE.md](PROJECT_ARCHITECTURE.md).

## Integrations

Self-serve first, in this order: Gmail API, Microsoft Graph / Outlook, document upload and processing, webhooks. Then QuickBooks Online, Samsara, Motive. McLeod, DAT, and Truckstop are partnership or contract gated and are deferred to Phase 2 and later; Phase 1 must not depend on them. See [INTEGRATION_GUIDE.md](INTEGRATION_GUIDE.md) for access requirements, including the Gmail restricted-scope verification and annual CASA security assessment trap.

## Repository layout

```
truckingops-ai/
  apps/
    web/                 # Next.js frontend (dashboard, login)
    api/                 # Node.js / TypeScript REST API
    agents/              # Python LangGraph agent service (skeleton; graphs in Phase 2)
  packages/
    shared/              # Shared types, validation schemas, constants
  infra/
    docker/              # Docker Compose for local dev, Dockerfiles
    terraform/           # AWS infrastructure (planned, Phase 7)
  db/
    migrations/          # PostgreSQL migrations 001-010 (all applied)
  docs/                  # Working docs and checklists
  .github/workflows/     # CI and deploy workflows (prepared; web UI adds them)
  tests/
    fixtures/            # Synthetic test documents, clearly marked as test data
```

## Local setup

Prerequisites: Node 24, Python 3.12, PostgreSQL 16, Redis 7. On this VM PostgreSQL and Redis are installed natively (Docker is not installed; see `docs/DEV_SERVICES.md`).

```bash
cp .env.example .env   # fill in local values; never commit .env
npm install
npm run db:migrate --workspace=@truckingops/api
npm run db:seed --workspace=@truckingops/api
npm run dev --workspace=@truckingops/api    # API on :3001
npm run dev --workspace=@truckingops/web    # web app on :3000
```

Run the tests: `npm run test --workspace=@truckingops/api` (27 tests, real PostgreSQL + Redis) and `npm run test --workspace=@truckingops/shared`. Agent service: `cd apps/agents && python -m pytest -q`. Full detail in [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md).

## Documentation

| Document                                                     | Contents                                                                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| [README.md](README.md)                                       | Vision, persona, MVP scope, stack (this file)                                                                                     |
| [PROJECT_ARCHITECTURE.md](PROJECT_ARCHITECTURE.md)           | Modular architecture, service boundaries, agent orchestration                                                                     |
| [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md)                     | Multi-tenant PostgreSQL schema (migrations 001–010 applied)                                                                       |
| [API_DOCUMENTATION.md](API_DOCUMENTATION.md)                 | REST API contract. Implemented in Phase 1: auth, organizations, users, dashboard, admin (see CHANGELOG). The rest remain PLANNED. |
| [AGENT_SPECIFICATIONS.md](AGENT_SPECIFICATIONS.md)           | Agents A-H: responsibilities, schemas, tools, approval gates                                                                      |
| [INTEGRATION_GUIDE.md](INTEGRATION_GUIDE.md)                 | Per-integration access, OAuth, webhooks, limits                                                                                   |
| [SECURITY.md](SECURITY.md)                                   | Security model, prompt-injection defences, approval controls                                                                      |
| [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md)                 | Local dev setup (verified steps), conventions, testing expectations                                                               |
| [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md)                   | Planned AWS deployment architecture                                                                                               |
| [TESTING_GUIDE.md](TESTING_GUIDE.md)                         | Unit, integration, agent, and end-to-end test plan                                                                                |
| [CHANGELOG.md](CHANGELOG.md)                                 | Version history                                                                                                                   |
| [ROADMAP.md](ROADMAP.md)                                     | Phases 0–11, acceptance criteria, out of scope for v1                                                                             |
| [PROJECT_STATUS.md](PROJECT_STATUS.md)                       | Current state, verified vs not verified, risks, next version                                                                      |
| [RESEARCH.md](RESEARCH.md)                                   | Phase 0 research summary with sources and open questions                                                                          |
| [PRODUCT_REQUIREMENTS.md](PRODUCT_REQUIREMENTS.md)           | Product requirements document (v0.1.3)                                                                                            |
| [PRICING_MODEL.md](PRICING_MODEL.md)                         | Pricing hypotheses, validation plan (v0.1.3)                                                                                      |
| [docs/PHASE0_CHECKLIST.md](docs/PHASE0_CHECKLIST.md)         | The Phase 0 items, with evidence pointers and status                                                                              |
| [docs/CUSTOMER_DISCOVERY.md](docs/CUSTOMER_DISCOVERY.md)     | Customer discovery, interview guide, validation report template (v0.1.1, PARTIAL)                                                 |
| [docs/PROBLEM_VALIDATION.md](docs/PROBLEM_VALIDATION.md)     | Problem validation, workflow ranking, success criteria (v0.1.2, PARTIAL)                                                          |
| [docs/TECHNICAL_RESEARCH.md](docs/TECHNICAL_RESEARCH.md)     | Technical research, live API verification, evaluations, ADRs (v0.1.4)                                                             |
| [docs/DEV_SERVICES.md](docs/DEV_SERVICES.md)                 | PostgreSQL and Redis provisioning on this VM (v0.2.1)                                                                             |
| [docs/PERMISSION_MATRIX.md](docs/PERMISSION_MATRIX.md)       | Role-permission matrix (v0.2.3/v0.2.4)                                                                                            |
| [docs/BACKUP_AND_RETENTION.md](docs/BACKUP_AND_RETENTION.md) | Backups and data retention (v0.2.1)                                                                                               |
| [docs/SECRETS_MANAGEMENT.md](docs/SECRETS_MANAGEMENT.md)     | Secrets rules and rotation (v0.2.5)                                                                                               |
| [docs/RECOVERY.md](docs/RECOVERY.md)                         | Recovery procedures (v0.2.5)                                                                                                      |
| [docs/CODING_STANDARDS.md](docs/CODING_STANDARDS.md)         | Coding standards, linting, formatting (v0.2.0)                                                                                    |
| [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md)                 | Branching, PRs, push gate (v0.2.0)                                                                                                |
| [docs/PHASE1_CHECKLIST.md](docs/PHASE1_CHECKLIST.md)         | The Phase 1 items, with evidence pointers and status                                                                              |

## How to read this repository

Start with this README, then [PROJECT_STATUS.md](PROJECT_STATUS.md) and [ROADMAP.md](ROADMAP.md). Architecture and agent decisions live in [PROJECT_ARCHITECTURE.md](PROJECT_ARCHITECTURE.md) and [AGENT_SPECIFICATIONS.md](AGENT_SPECIFICATIONS.md). Nothing in the `docs/` folder should be read as implemented functionality beyond what [CHANGELOG.md](CHANGELOG.md) and [PROJECT_STATUS.md](PROJECT_STATUS.md) record as implemented and verified. Any document that describes a feature as working without that evidence is wrong; report it.

## Product principles

1. Deliver completed operational work, not access to AI.
2. Every agent solves a real operational problem.
3. Every workflow is measurable.
4. Every external action is authorized.
5. Every important decision is traceable.
6. Every customer retains control over their business operations.

## Contributing and status

This repository is in Phase 1 (complete, built and verified locally, not yet pushed). The GitHub repository `mrpythonist/truckingOps-ai` holds Phase 0 v0.1.0–v0.1.4 at head `2d993367` (Phase 0 remainder pushed 2026-12-04, 10 files). Phase 1 (v0.2.0–v0.2.5) is built locally and waiting for Aqib's push approval under the push gate. Follow the execution protocol in the project brief: read the README, PROJECT_STATUS.md, ROADMAP.md, and CHANGELOG.md at the start of every working session, inspect git status, and continue from the actual project state.

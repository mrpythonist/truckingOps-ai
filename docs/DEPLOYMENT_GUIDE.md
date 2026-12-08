# Deployment Guide

Status: **Planned, Phase 0. No deployment exists, no AWS account has been provisioned for this project, and nothing described here has been built or tested.** This document is an aspirational architecture for Phase 7. Do not quote it as a live environment.

## 1. Target architecture (planned, AWS)

```
                          Internet
                             |
                    +--------v---------+
                    |  CloudFront CDN  |  (static web assets)
                    +--------+---------+
                             |
                    +--------v---------+
                    |  Application     |  (Next.js frontend, ALB)
                    |  Load Balancer   |
                    +--------+---------+
                             |
              +--------------+--------------+
              |                             |
     +--------v---------+          +--------v---------+
     |  ECS / Fargate   |          |  ECS / Fargate   |
     |  API service     |          |  Agent service   |
     |  (Node.js/TS)    |          |  (Python)        |
     +--------+---------+          +--------+---------+
              |                             |
     +--------v---------+          +--------v---------+
     |  RDS PostgreSQL  |          |  ElastiCache     |
     |  (Multi-AZ)      |          |  Redis (BullMQ)  |
     +------------------+          +------------------+
              |
     +--------v---------+
     |  S3 (documents)  |
     |  + KMS encryption |
     +------------------+
```

## 2. Planned components

| Component | Planned choice | Notes |
|---|---|---|
| Frontend hosting | Next.js on ECS/Fargate behind an ALB, static assets on CloudFront | Server components render on ECS; no separate static host is assumed until measured |
| API service | ECS/Fargate, Node.js/TypeScript, auto-scaling on CPU and request count | Stateless; sessions in the database or Redis, never in memory |
| Agent service | ECS/Fargate, Python/LangGraph | Separate task definition so its scaling and resource limits are independent of the API |
| Database | RDS PostgreSQL, Multi-AZ, encrypted at rest | Automated backups with point-in-time recovery; read replica only when read load justifies it |
| Queue and cache | ElastiCache Redis | BullMQ queues; separate Redis database or instance for sessions if needed |
| Object storage | S3, versioned, KMS-encrypted, lifecycle rules to cheaper storage for old documents | Presigned URLs for uploads and downloads; no public buckets |
| Secrets | AWS Secrets Manager | Database passwords, encryption keys, provider client secrets, LLM keys |
| DNS and TLS | Route 53, ACM certificates | TLS 1.2 minimum; HSTS enabled |
| Networking | VPC with public and private subnets; database, Redis, and agent service in private subnets; only the ALB is public | NAT gateway for outbound provider calls from private subnets |
| CI/CD | GitHub Actions (or equivalent) | Build, test, and deploy on merge to `main`; migrations run as a separate, reviewed step, never automatically on every deploy without a rollback plan |
| Monitoring | CloudWatch, Sentry, OpenTelemetry | Structured logs, traces, alerts on error rate, latency, queue depth, and cost |
| Backups | RDS automated backups plus S3 versioning | Restore tested quarterly in staging; see [SECURITY.md](SECURITY.md) |

## 3. Environments (planned)

| Environment | Purpose | Data |
|---|---|---|
| Local | Development on a developer machine | Synthetic data only |
| Staging | Pre-production verification, integration testing against provider sandboxes | Synthetic data only, clearly marked |
| Production | Paying customers | Real customer data, encrypted, backed up |

Production data never enters staging or local environments. Staging uses provider sandbox accounts (Gmail test users, Intuit sandbox company, Samsara/Motive sandbox where available), never production provider accounts.

## 4. Deployment process (planned)

1. Code is merged to `main` through a reviewed pull request with passing CI.
2. CI builds versioned container images for the API, the agent service, and the web app, and tags them with the release version.
3. Database migrations are reviewed separately and applied to staging first. The migration is verified (tables exist, seed data is correct, the application starts) before production is touched.
4. The release is deployed to staging and verified with the smoke test suite.
5. Production deployment is a rolling update. The previous version remains available for rollback until the new version is verified healthy.
6. A release is recorded in [CHANGELOG.md](../CHANGELOG.md) with the version, the changes, the database changes, the tests performed, and the known issues.

## 5. Scaling notes (planned, not yet needed)

- The modular monolith scales horizontally at the ECS service level first. The agent service scales independently of the API because LLM calls are the slowest and most expensive part of the system.
- BullMQ concurrency is tuned per queue. Document processing and agent runs are the queues most likely to need more workers.
- Database scaling starts with right-sizing and indexes, then a read replica for analytics queries. Sharding is out of scope for v1 and is not planned until a measured need exists.
- Cost controls are part of deployment, not an afterthought: per-tenant LLM budgets, alerts at 50%, 80%, and 100% of budget, and a pause on new agent runs at 100%. See [PROJECT_ARCHITECTURE.md](PROJECT_ARCHITECTURE.md).

## 6. What is not decided yet

- The AWS region (to be chosen before the first staging deployment; US East is the default assumption, not a decision).
- The exact CI/CD provider and the infrastructure-as-code tool (Terraform is the planned default; the choice is confirmed in Phase 7).
- Whether the frontend is served from ECS or from a static host with server-side rendering elsewhere. The decision is made when the frontend exists and its rendering needs are measured.
- Backup retention periods beyond the 30-day minimum, and the recovery time and recovery point objectives. These are agreed before the first production pilot.

## 7. Rollback (planned)

- Every release keeps the previous container image tagged and available.
- Database migrations are written to be reversible where possible. A migration that cannot be reversed (for example, dropping a column with data) is called out in the pull request and in the changelog, and the release plan includes a forward fix rather than a rollback.
- A failed production deployment triggers a rollback to the previous image and a post-incident review.

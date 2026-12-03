# Project Architecture

Status: **Design, Phase 0. No code is implemented yet.** This document describes the intended architecture for Phase 1 onward. Nothing here is a claim about a running system.

## 1. Architectural choice: modular monolith first

TruckingOps AI starts as a modular monolith, not a microservices system. The reasons are practical: the team is small, the domain is a single coherent workflow (load to invoice), and the failure modes that matter most (a load created twice, an invoice submitted with the wrong amount, an approval skipped) are transactional and cross-cutting. Splitting services early would make those guarantees harder, not easier.

The monolith is modular, not monolithic in the bad sense. Each module has a clear boundary, its own tests, and a defined interface. A module may be extracted into a separate service later only when a measured workload justifies it (for example, document processing throughput or agent execution volume). The one deliberate exception is the agent service: it runs as a separate Python process because LangGraph and the LLM runtime are Python, while the main API is Node.js/TypeScript. That split is a language boundary, not a microservices strategy.

## 2. System overview

```
                        +------------------+
                        |  Next.js web app |
                        |  (React, TS,     |
                        |   Tailwind)      |
                        +--------+---------+
                                 | HTTPS, session/JWT
                        +--------v---------+
                        |  Node.js / TS    |
                        |  REST API        |
                        |  auth, RBAC,     |
                        |  tenants, rules, |
                        |  approvals       |
                        +--+----+----+-----+
                           |    |    |
              +------------+    |    +-------------+
              |                 |                  |
     +--------v------+ +--------v-------+ +--------v------+
     | PostgreSQL    | | Redis +        | | Python agent  |
     | (primary      | | BullMQ queues  | | service       |
     |  data store)  | | (jobs,         | | (LangGraph,   |
     |               | |  retries)      | |  tools, HITL) |
     +---------------+ +----------------+ +--------+------+
                                                 |
                                        +--------v------+
                                        | S3-compatible |
                                        | object store  |
                                        | (documents)   |
                                        +---------------+
```

External systems (Gmail, Microsoft Graph, QuickBooks Online, Samsara, Motive) connect only through the integration layer in the API service and through adapter interfaces. No agent calls an external API directly except through an authorized tool that routes via the backend. See [INTEGRATION_GUIDE.md](INTEGRATION_GUIDE.md).

## 3. Components

### 3.1 Frontend: Next.js web app (`apps/web`)

- Next.js with React and TypeScript, Tailwind CSS, one consistent professional component system.
- Responsive desktop and mobile layouts. The primary user is at a desk; the mobile view covers approvals, exceptions, and status checks.
- Screens: customer dashboard, agent management, approval center, integration center, activity center, loads, documents, invoices, payments, exceptions, analytics, settings.
- Every screen renders real backend data. No fake metrics, no fabricated operational activity, no placeholder charts presented as live data. Empty states say the data is empty.
- The approval UI shows the actual pending payload (amounts, references, source document) with diffs and validation warnings, not a bare "approve?" button.

### 3.2 Main backend: Node.js / TypeScript API (`apps/api`)

Owns everything deterministic and everything authoritative:

- Authentication and sessions, role-based access control, tenant resolution.
- All CRUD for organizations, users, fleets, trucks, trailers, drivers, brokers, customers, loads, documents, invoices, payments.
- Business rules and validation: required fields, duplicate detection, rate matching, invoice amount comparison. These are deterministic functions, tested as unit tests, and they do not depend on an LLM.
- Approval and exception workflows: creation, decision recording, state transitions.
- Integration management: OAuth flows, encrypted credential storage, webhook receipt and signature validation, sync history, health monitoring.
- Audit logging: every actor, action, timestamp, input, decision, and result.
- Usage metering: agent executions, documents processed, LLM tokens, external API requests, storage.
- Job enqueueing to BullMQ for async work (email polling, document processing, agent runs, report generation).

The API is the only component that writes business records. Agents propose; the API disposes.

### 3.3 Agent service: Python / LangGraph (`apps/agents`)

Owns language understanding, document extraction, classification, and reasoning. It does not own business truth.

- One LangGraph graph per workflow family (load intake, document processing, invoice preparation, payment follow-up, tracking, communication, compliance flagging, intelligence summaries).
- One thread per load: `thread_id` is the load ID (or a stable workflow execution ID derived from it). Reusing the same `thread_id` resumes the same conversation and state; a new one starts a new thread.
- A durable checkpointer persists state after every step. Development may use an in-memory saver; production uses a Postgres-backed checkpointer so a run survives crashes and restarts and can pause for hours or days waiting on a human.
- Structured LLM outputs via Pydantic models (`RateConfirmation`, `LoadDraft`, `InvoiceDraft`, and others defined in [AGENT_SPECIFICATIONS.md](AGENT_SPECIFICATIONS.md)). Provider-native structured output where the model supports it, tool-calling fallback otherwise. Pydantic validation is the gate before any draft is shown to a human; raw LLM JSON is never trusted.
- Deterministic validation runs outside the LLM: after extraction, a validation node checks required fields, numeric consistency, and duplicate candidates using database queries and pure functions. The LLM extracts; the code validates.
- Model abstraction layer: the agent service calls LLMs through one interface so the provider and model can change per tenant, per agent, or per cost budget without rewriting agents. No agent hardcodes a provider.
- Cost tracking: every agent run records model, tokens in/out, estimated cost, duration, and tool calls. Runs stop when they exceed a configured budget. See section 7.

### 3.4 PostgreSQL

The primary data store. Normalized, multi-tenant schema; see [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md). pgvector is used only where semantically relevant (for example, matching a document or email to similar past loads), and only after a measured need. It is not a default dependency of the load-to-invoice path.

### 3.5 Redis and BullMQ

Redis backs BullMQ job queues in the Node.js API. Queues cover: email polling and ingestion, document processing, agent run requests, invoice submission, notification delivery, report generation. BullMQ provides retries with backoff, delayed jobs, rate limiting per queue, and job deduplication via job IDs. Every external operation enqueued is idempotent: re-running a job with the same idempotency key must not duplicate a load, an invoice, or an email send.

### 3.6 S3-compatible object storage

All documents (rate confirmations, BOLs, PODs, invoices, attachments) live in object storage, keyed by organization and load, never as blobs in database columns. The database stores metadata, checksums, and storage keys. Uploads are scanned for malware before processing (strategy in [SECURITY.md](SECURITY.md)).

### 3.7 Observability

- Structured JSON logs from the API and the agent service, with `organization_id`, `load_id`, `execution_id`, and `trace_id` on every record.
- OpenTelemetry tracing across API, queues, and agent runs, so one load's journey from email to invoice is one trace.
- Sentry for error tracking in both services.
- Agent execution tracing: every graph step, tool call, LLM call, interrupt, and approval decision is recorded in `agent_executions` and linked to the workflow execution.
- Cost and usage monitoring: per-tenant, per-agent, per-run token and cost rollups, with alerts on budget overrun.

## 4. Agent orchestration

### 4.1 State machine per workflow

Each workflow is an explicit state machine, not a free-form agent loop:

```
RECEIVED -> EXTRACTING -> VALIDATING -> AWAITING_APPROVAL -> APPROVED
  -> PROCESSING -> AWAITING_INVOICE_APPROVAL -> SUBMITTED -> TRACKED
  -> COMPLETED
   \-> EXCEPTION (from any state, on validation failure, ambiguity, or error)
   \-> CANCELLED (human cancellation)
```

Typed input and output schemas govern every node. A node that receives the wrong shape fails loudly and creates an exception; it never coerces silently.

### 4.2 Human-in-the-loop: two mechanisms, used for different gates

**Explicit `interrupt()` nodes for draft gates.** Approving a load draft or an invoice draft is a structured decision about a payload, not a tool call. The graph calls `interrupt()` with the draft, diffs against the source document, validation warnings, and the source document reference. The graph pauses, state is saved by the checkpointer, and the approval center surfaces it. Resume uses `Command(resume={"decision": "approved" | "edited" | "rejected", "edits": {...}})` with the same `thread_id`. The payload must be JSON-serializable. The node re-runs from the top on resume, so side effects live inside idempotent tasks or after the interrupt, never before it.

**`HumanInTheLoopMiddleware` for tool gates.** Tool calls that cause external effects (send an email, submit an invoice to QuickBooks Online, send a broker communication) are gated by middleware that interrupts before the tool runs, so the side effect cannot fire until decided. Decisions are approve (execute as proposed), edit (modify arguments first), reject (skip and return feedback to the agent), or respond (human message returned as a synthetic tool result). Per-call interrupt mode is used for these gates so each gated call gets its own interrupt, answered by ID.

Both mechanisms record the same audit fields: who decided, when, which version of the draft or tool call, what edits were made, and the execution result.

### 4.3 Execution limits and failure handling

- **Step limit:** a maximum number of graph steps per run (configurable per agent, default in the low tens). Exceeding it ends the run as an exception, not a silent stop.
- **Timeout:** a per-run wall-clock timeout. A timed-out run is resumable from its last checkpoint where the workflow allows it; otherwise it becomes an exception for human review.
- **Retries:** tool calls retry with backoff on transient failures (rate limit, network error). Permanent failures (invalid credentials, malformed document, provider rejection) fail fast into an exception.
- **Failure recovery:** the checkpointer is the recovery mechanism. A crashed run resumes from the last saved state with the same `thread_id`. Duplicate side effects are prevented by idempotency keys on every external call.
- **Cancellation:** a human can cancel a workflow execution at any time. Cancellation stops further tool calls, marks in-flight work cancelled, and records the cancelling actor.
- **No uncontrolled agent-to-agent communication.** Agents do not call each other directly. They communicate through the workflow state, the database, and the API: Agent A writes a draft load, the workflow advances, Agent E reads it. Orchestration is the graph; agents are nodes and tools inside it.

### 4.4 Agent permissions

Each agent has a declared tool allowlist (see [AGENT_SPECIFICATIONS.md](AGENT_SPECIFICATIONS.md)). The agent runtime enforces it: a tool not on the list cannot be invoked, even if the model requests it. Sensitive tools (send email, submit invoice, create QuickBooks record, dispatch a driver) additionally require a human approval decision recorded before execution. Agents never execute unrestricted database queries and never call external APIs except through authorized tools that route via the backend services.

## 5. Multi-tenancy

- Every tenant row carries `organization_id`. Tenant isolation is enforced at the application layer and by database design; the choice between row-level security and app-enforced scoping is decided in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) (app-enforced scoping with a mandatory tenant filter, plus a planned RLS evaluation before production).
- Every customer has isolated data, configurations, integrations, documents, and agent execution permissions. An agent run is always scoped to one organization; there is no cross-tenant agent execution.
- Configuration is per tenant: which agents are enabled, approval policies per action category, cost budgets, integration credentials, document retention.
- Files in object storage are namespaced by organization ID. A signed URL is issued only for the requesting tenant.

## 6. Idempotency and retries

- Every inbound webhook and every email ingestion carries an idempotency key (provider message ID, webhook delivery ID, or a hash of the payload). Reprocessing the same key returns the original result without creating a duplicate load, document, or invoice.
- Every outbound operation (invoice submission, email send, QuickBooks create) carries an idempotency key stored with the request. Retries reuse the key.
- Queue jobs are deduplicated by job ID derived from the idempotency key.
- Duplicate load detection is a business rule, not just a technical dedupe: same broker, same load reference, overlapping dates, or a matching rate confirmation hash raises a duplicate candidate for human review even when the technical key differs.

## 7. Cost and budget controls

Uncontrolled agent execution can generate unexpected LLM and API spend. Controls:

- Per-tenant monthly budget for LLM cost, with per-agent sub-budgets.
- Per-run step and token caps; the run stops and raises an exception when exceeded.
- Model selection per agent and per task: cheap models for classification, stronger models only for extraction and reasoning where measured accuracy requires it.
- Usage records written for every run (`usage_records`): tokens, estimated cost, documents processed, external API calls, storage.
- Admin visibility: cost per tenant, per agent, per workflow, per day. Alerts at 50%, 80%, and 100% of budget. At 100%, new agent runs pause and queue for human decision rather than silently spending.

## 8. Security summary

Full detail in [SECURITY.md](SECURITY.md). The architectural points that matter here:

- Authentication is session/JWT based with RBAC; roles are Owner, Dispatcher, Office/AR Clerk, Safety, and Platform Admin, with permissions checked on every request.
- OAuth access and refresh tokens are encrypted at rest; encryption keys live in a secrets manager, never in the repository.
- All email, attachment, and document content is treated as untrusted data. Instructions embedded in documents or emails never override system policies, tenant permissions, or agent tool restrictions.
- Webhook signature validation on every inbound webhook; unsigned or invalidly signed requests are rejected before processing.
- Backups and recovery are designed from Phase 1, not bolted on later.

## 9. What this architecture deliberately does not do in v1

- No microservices split beyond the Python agent service.
- No McLeod, DAT, or Truckstop integration in Phase 1 (partnership-gated; see [INTEGRATION_GUIDE.md](INTEGRATION_GUIDE.md)).
- No autonomous dispatch, no automatic load booking, no automatic driver assignment. Those actions always require human approval, and in v1 they are out of scope entirely except as prepared drafts.
- No compliance certification of any kind. Agent G flags; humans decide.
- No pgvector semantic search in the critical path until a measured need exists.
- No real-time telematics streaming; tracking in v1 is polling authorized APIs and processing webhooks, not a live stream.

## 10. Evolution path

- Stage 1 (v1): the modular monolith described here, Gmail/Outlook ingestion, QuickBooks Online invoice push, Samsara/Motive read-only tracking, human approval at both gates.
- Stage 2: configurable workflows per tenant, additional integrations, customer-level agent controls, automated onboarding.
- Stage 3: advanced orchestration, more TMS providers, operational intelligence at scale, increased autonomy within customer-approved permissions, only where measurement supports it.

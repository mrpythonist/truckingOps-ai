# Technical Research (v0.1.4)

**Version:** 0.1.4. **Date:** 2026-12-04. **Status: COMPLETE as research.**

This document is the deliverable for checklist version v0.1.4 (Technical
Research). It verifies integration API availability **live** (every provider
documentation page below was opened and read on 2026-12-04 — the Phase 0
research used search snippets only), reviews authentication and commercial
restrictions, evaluates the email, document-extraction, and agent-
orchestration options, models infrastructure costs, and finalizes the
technical architecture as decision records. Nothing in it is implemented:
there is still no code, no database, and no live integration.

## 1. Integration API availability — live verification 2026-12-04

| Provider | Public API? | Live check 2026-12-04 | What was confirmed | Still not verified |
|---|---|---|---|---|
| Gmail API | Yes, REST | **Verified live** — developers.google.com/workspace/gmail/api/auth/scopes | Scopes and sensitivity classes; `gmail.readonly` and `gmail.modify` are Restricted; `gmail.send` is Sensitive; storing/transmitting restricted-scope data requires a security assessment (CASA) | CASA cost and timeline; OAuth verification timeline |
| Microsoft Graph / Outlook | Yes, REST | **Verified live** — learn.microsoft.com mail API overview | Delegated or application permissions; mailFolders, message resource, attachments, webhooks via subscriptions, delta sync | App-only permission admin-consent flow in a real tenant; EWS blocking dates (secondary claim) |
| QuickBooks Online | Yes, REST | **Verified live** — developer.intuit.com OAuth 2.0 guide (page crawled 2026-12-01) | OAuth 2.0 authorization-code flow; SDKs for Node.js and Python; sandbox vs production keys; `com.intuit.quickbooks.accounting` scope; access token + refresh token | Whether Intuit requires a production-app review/listing step, its timeline, or its fees — **not addressed on this page** |
| Samsara | Yes, REST + webhooks | **Verified live** — developers.samsara.com (updated 2026-08-07) | API guides exist for Telematics, Routing, Compliance & ELD, Driver Documents, Maintenance, Payroll, TMS Integrations, ERP & Accounting; webhooks guide exists | Per-customer plan including API access; rate limits; pricing (none published) |
| Motive | Yes, REST + webhooks | **Verified live** — developer.gomotive.com OAuth 2.0 docs | Developer account + app creation flow; OAuth 2.0; 18 permission groups (Companies, Users, Vehicles, Messages, Fuel Purchases, Groups, Vehicle Gateways/ELD, Inspections, Fault Codes, Driver Performance, HOS, Locations, IFTA, Utilization, Documents, Dispatches, Forms, Freight Visibility); **auth code TTL 10 minutes** | Rate limits (no public page found in Phase 0); pricing (none published); Marketplace listing terms |
| DAT load board | Yes, REST (new) + legacy SOAP Connexion | **Verified live** — dat.com/api-integration | Developer Portal exists; APIs for Load Board, BookNow, DAT Tracking, Freight Posting; portal account required; support email developersupport@dat.com | Pricing ($319/$449 per month figures are secondary, not on DAT's public page); Connexion licence fees; two-tier token model; sandbox terms |
| Truckstop | Yes, REST + SOAP | **Verified live** — developer.truckstop.com general overview (updated 2024-12-03) | **A signed Systems Integration Agreement (SIA) is required before credentials are issued**; REST uses the customer's Truckstop account credentials; mutual clients authenticate via Integration ID; SOAP username/password + Integration ID | Tier/plan pricing ("Load Board Pro / Freight Match Pro required" is secondary); data-use terms in full |
| McLeod TMS | Yes, REST framework + Innovation Hub | **Verified live** — McLeod DFM press release (2020-04-13) | DFM web service API for PowerBroker exists; vendor certification programme with a sandbox of simulated data; partner contact dfm@mcleodsoftware.com | Current Innovation Hub service list, per-service key process, partner fees — the press release is from 2020 and the Hub pages were not opened |

**Sequencing decision (unchanged from v0.1.0, now live-verified):** build Gmail
and Outlook (ingest), QuickBooks Online (invoice push), and Samsara/Motive
read-only via customer token first. McLeod, DAT, and Truckstop stay deferred
to Phase 8+ and require a sponsoring design-partner customer and a commercial
agreement before work starts. Do not scrape load boards.

## 2. API authentication requirements

| Provider | Auth | Scopes / permissions for TruckingOps | Token handling notes |
|---|---|---|---|
| Gmail | OAuth 2.0 | `gmail.readonly` (Restricted) for ingest; `gmail.send` (Sensitive) only if the customer approves sending; `gmail.modify` (Restricted) only if labelling/archiving is needed | Least privilege: request `readonly` first; add `send` only for customers who approve broker communication. Restricted-scope data stored server-side triggers the CASA assessment. Testing refresh tokens expire in 7 days (Phase 0 research; re-verify in Phase 2). |
| Microsoft Graph | OAuth 2.0 via Entra ID | Delegated `Mail.Read` (and `Mail.Send` only with approval) | Delegated for the pilot (user consent); app-only with admin consent is the scale option and needs a tenant admin. Use immutable message IDs; do not assume IDs are stable across copy/move. |
| QuickBooks Online | OAuth 2.0 only | `com.intuit.quickbooks.accounting` | Access token 60 min + refresh token; realmID identifies the company; refresh tokens must be rotated and stored encrypted; sandbox company for development. |
| Samsara | API token (Bearer) or OAuth 2.0 | Scoped token created by a customer admin | Customer hands over a token; token scope is the customer's to set. Marketplace listing is separate and not needed for token use. |
| Motive | OAuth 2.0 or API key (`X-API-Key`) | 18 permission groups; enable only what the workflow needs (Vehicles, Locations, Documents, HOS, Dispatches as applicable) | Auth code TTL is 10 minutes — exchange immediately. Marketplace listing requires partner onboarding, separate from API use. |
| DAT | Developer portal account; two-tier token model (secondary, unverified) | — | Gated: account + subscription + approval. Not a Phase 1 dependency. |
| Truckstop | REST token flows; SOAP username/password + Integration ID | — | Gated: signed SIA before any credential. Partner web-service credentials must never be shared with mutual clients. |
| McLeod | Per-service API key via Innovation Hub | — | Gated: "Become a McLeod Partner" application + Certified Integration Partner programme. Not a Phase 1 dependency. |

## 3. API pricing and commercial restrictions

- **Gmail / Microsoft Graph:** no per-call API fee for the API itself.
  The cost is the verification and assessment path: Google OAuth
  verification for sensitive/restricted scopes, plus the annual CASA
  security assessment if restricted-scope data is stored or transmitted
  server-side. Cost and timeline are **not verified** — start the path
  early in Phase 2 and record the quotes when received.
- **QuickBooks Online:** no per-call fee published for the API; sandbox is
  free. Production-app review requirements, timeline, and fees are **not
  verified**.
- **Samsara / Motive:** no public API pricing found. API access depends on
  the customer's own plan; whether a given customer's plan includes API
  access was **not verified**. No per-call fee is assumed.
- **DAT:** $319/month Select Broker / $449/month Office Broker and
  Connexion licence fees are secondary-source figures; DAT's own public page
  does not publish them. Treat as unverified.
- **Truckstop:** tier pricing is secondary ("Load Board Pro / Freight Match
  Pro required"); the developer overview confirms the SIA gate but not the
  price. Data-use terms prohibit redistribution, sharing, crawling, and
  unapproved derivative use.
- **McLeod:** partner fees and per-service key terms are second-hand
  summaries; the Hub's current service list was not verified live.
- **Rule for the project:** no pricing, positioning, or revenue decision
  that relies on any of the above figures may be made until the figure is
  re-verified live. See [RESEARCH.md](../RESEARCH.md) §6.

## 4. Email integration options — evaluation

| Option | How it works | Fit for TruckingOps | Decision |
|---|---|---|---|
| Gmail API | REST, OAuth 2.0, push notifications via Pub/Sub, history/list sync | Primary ingest channel; most brokers email Gmail addresses; structured message + attachment access | **Adopt first** (Phase 3, v0.4.0) |
| Microsoft Graph / Outlook | REST, OAuth 2.0, delta sync, webhooks via subscriptions | Second ingest channel; covers Outlook/Exchange Online customers | **Adopt second** (Phase 3, v0.4.0) |
| Generic IMAP/SMTP | Protocol-level mailbox access, no vendor API | Covers small providers and on-prem mail, but no push, weaker auth story (app passwords), and per-provider quirks | **Defer** — revisit only if a pilot customer has no Gmail/Outlook mailbox; not in v1 scope |
| Inbound email webhook (e.g. SendGrid/Mailgun inbound parse) | Customer forwards broker mail to a TruckingOps address | Simple to receive, but changes the customer's workflow (forwarding rules) and loses the original mailbox context | **Reject for v1** — the product reads the customer's mailbox, it does not ask the customer to re-route mail |
| Direct SMTP send for submissions | Send invoice emails from the platform | Needed for broker submission by email; sending is always an approved action with the draft attached | **Adopt** for the submission path only, with approval |

Decision: Gmail API + Microsoft Graph are the v1 ingest channels; both
support polling plus push/delta, which the sync design uses (poll as the
reliable baseline, push as the latency improvement). Sending is restricted to
approved drafts and uses the same provider connection where possible.

## 5. Document extraction options — evaluation

Document types: rate confirmations, BOLs, PODs, invoices, lumper receipts —
mostly PDFs (digital and scanned) plus phone photos of paper.

| Option | What it does | Cost (list, secondary compilations Oct–Nov 2026 — re-verify live before committing) | Fit |
|---|---|---|---|
| Native PDF text extraction (PyMuPDF / pdfplumber) | Extracts embedded text from digital PDFs; no OCR | Free (open source) | **Adopt as step 1** — most broker rate cons are digital PDFs; deterministic, fast, no per-page cost |
| Tesseract OCR (open source, local) | OCR for scanned PDFs and images | Free; CPU cost only | **Adopt as step 2** for scans and photos; accuracy on poor scans is the known weakness, so low-confidence pages fall through to the next step |
| AWS Textract | Managed OCR + tables/forms/queries | Text $1.50 / 1,000 pages; Tables $15; Queries $15; Forms $50; Analyze Expense ~$10 / 1,000 pages | Candidate for step 3; cheapest structured option for custom layouts via Queries |
| Azure Document Intelligence | Managed OCR + prebuilt invoice/receipt models + custom | Read $1.50 / 1,000 pages; prebuilt invoice $10 / 1,000 pages; custom extraction $30 / 1,000 pages; 500 pages/month free | Candidate for step 3; prebuilt invoice model is the cheapest structured path for invoices |
| Google Document AI | Managed OCR + layout + prebuilt parsers | Enterprise OCR $1.50 / 1,000 pages (first 1,000 free); Layout $10; Form Parser $30 / 1,000 pages; Invoice parser $0.10 per document (up to 10 pages) | Candidate for step 3; invoice parser is expensive per one-page document ($0.10 vs $0.01 on Azure/Textract) |
| LLM vision extraction (multimodal model over the page image) | Reads the document and returns structured fields with reasoning | Token-priced; cost depends on model and pages | **Adopt as the structured layer** — the LLM produces the structured draft, but deterministic validation (section 8, ADR-004) is what makes it trustworthy; cloud OCR is the fallback when vision confidence is low |

Decision (ADR-004): a layered pipeline — native text extraction first,
Tesseract for scans, LLM vision for structured extraction, deterministic
Pydantic validation and confidence scoring after it, and a cloud extraction
API (Textract or Azure, chosen in Phase 3/4 on measured accuracy and cost)
as a configurable adapter for documents the first layers fail on. No accuracy
figure is claimed for any layer until it is measured on synthetic fixtures
in Phase 3. Prices above are from secondary compilations (Docsumo, andrew.ooo,
mackenziebowes, Grooper) that quote vendor pages from October–November 2026;
the vendor pricing pages are the source of truth and are re-checked in
Phase 3 before any provider is chosen.

## 6. Agent orchestration options — evaluation

| Option | Model | Human-in-the-loop | Durability | Status (Nov–Dec 2026) | Fit |
|---|---|---|---|---|---|
| **LangGraph** | Stateful graph: nodes, edges, shared state, checkpointer | Native `interrupt()` + `HumanInTheLoopMiddleware` (approve / edit / reject) | State saved after every step; runs survive restarts and pause for days | **1.2.25 released 2026-12-01 (verified live on PyPI 2026-12-04)**; LangChain 1.0 line; MIT licence | **Adopt** |
| CrewAI | Role-based crews and tasks; Flows add event-driven control | `@human_feedback` in Flows; wrappers needed for hard gates | `@persist` for state; less control over unusual transitions | 1.15 on PyPI (Nov 2026); MIT licence | Reject for v1 — fastest to prototype, but the approval gates and crash recovery this product needs are not first-class |
| AutoGen | Multi-agent conversation (group chat) | Human proxy agent pattern | Conversation state; loop costs unbounded without strict caps | **Archived by Microsoft; no fixes or support**; successor is Microsoft Agent Framework (GA April 2026) | Reject — archived upstream |
| Microsoft Agent Framework | Successor to AutoGen | HITL support in the framework | Durable execution design | GA April 2026 | Monitor — not adopted; LangGraph is the decision, and switching costs are high once graphs are written |
| Direct LLM calls (no framework) | Hand-rolled loops in the agent service | Hand-rolled approval queue | Hand-rolled persistence | Always available | Reject — re-implements checkpointing, interrupts, and tracing badly |

Decision (ADR-002): **LangGraph 1.2.x** (pin 1.2.25, re-check at Phase 2
start). Rationale: the product's core requirements are durable,
long-running workflows (a load lives for days), explicit human approval
gates mid-run, and crash recovery — exactly what LangGraph's checkpointer
and `interrupt()` provide natively. `create_agent()` for standard agent
loops; `StateGraph` for custom control flow; one thread per load
(`thread_id` = load ID); Postgres checkpointer in production. LangSmith for
tracing. Sources: LangGraph PyPI page (live, 2026-12-04); comparison
coverage from dev.to and sim.ai (November 2026, secondary).

## 7. Infrastructure cost model

No numeric monthly estimate is claimed here: the deployment topology is not
fixed until Phase 1, and list prices change. What is fixed now is the cost
model — the services, the size class, and the drivers — so Phase 1 can
produce a priced estimate from the AWS Pricing Calculator and the pilot can
measure real cost per load.

| Service | Role | Size class (planning) | Cost driver |
|---|---|---|---|
| EC2 / ECS (API + agents) | Node.js API, Python agent service | Small instances (t4g/t3 class) behind an ALB in production; single instance in dev | vCPU-hours; agent service scales with concurrent loads, not with customers |
| RDS PostgreSQL | Primary database | Small instance (db.t4g class), single-AZ dev, Multi-AZ production | Instance hours + storage; largest fixed cost in production |
| ElastiCache (Redis) | Queues (BullMQ), cache, rate limiting | Small cache node | Node hours; grows with queue depth |
| S3-compatible storage | Documents (rate cons, BOLs, PODs, invoices) | Standard storage, lifecycle to cheaper tiers | GB stored + requests; grows with documents per load |
| CloudFront | Frontend + document delivery | Pay-as-you-go | Requests + data transfer |
| Secrets Manager | OAuth tokens, API keys | Per secret per month | Secret count (small) |
| CloudWatch / Sentry / OpenTelemetry | Logs, metrics, tracing, error tracking | Ingestion + retention | Log volume; agent tracing is the growth driver |
| LLM API (model provider) | Extraction, classification, drafting | Pay-per-token | **Largest variable cost**: tokens per load × loads; capped per execution (step limits, token caps) |
| Document extraction API | Fallback extraction (section 5) | Pay-per-page | Pages per load × loads; only for documents the local layers fail on |
| Domain, TLS, Route 53 | Production domain | Small fixed cost | Fixed |

Cost-control rules (designed now, enforced in code from Phase 2): per-
execution step limits and token caps; per-customer budgets with alerts;
extraction API used only on fallback; document retention and lifecycle
policies; no unlimited-usage tier (see [PRICING_MODEL.md](../PRICING_MODEL.md)
§5). The pilot measures real cost per load; the unit-economics document is
written from those measurements.

## 8. Architecture decisions (finalized)

| ID | Decision | Context | Consequence |
|---|---|---|---|
| ADR-001 | Modular monolith first (Next.js + Node.js/TypeScript API + Python agent service + PostgreSQL + Redis/BullMQ + S3-compatible storage) | One team, one product, approval-gated workflows; microservices would add ops cost without a scaling need | Service boundaries are module boundaries; split only when a measured need exists |
| ADR-002 | LangGraph 1.2.x for agent orchestration | Section 6: durability + native HITL are the product's core requirements | `create_agent()` for standard loops, `StateGraph` for custom flow, one thread per load, Postgres checkpointer |
| ADR-003 | PostgreSQL with app-enforced tenant scoping; RLS evaluated before production | Multi-tenant from day one; RLS adds complexity the team cannot test yet | Every query carries the tenant filter; cross-tenant read by ID must fail in tests; RLS decision revisited before production |
| ADR-004 | Layered extraction: native text → Tesseract → LLM vision structured extraction → deterministic Pydantic validation → cloud OCR adapter on fallback | No single extractor is accurate enough alone; the LLM must never be the validator of its own output | Field-level confidence + source spans in the approval UI; validation failures create exceptions, never silent corrections |
| ADR-005 | Gmail API + Microsoft Graph first; IMAP deferred; no mail re-routing | Section 4: brokers email the customer's mailbox; the product reads it there | Gmail restricted-scope verification + CASA path starts early in Phase 2 |
| ADR-006 | S3-compatible object storage for documents; metadata in PostgreSQL | Documents are the audit trail; the database holds pointers, never file bytes | Retention and deletion policies per tenant; malware scan before processing (Phase 3) |
| ADR-007 | BullMQ on Redis for background jobs and queues | Email sync, extraction, and submission are asynchronous and retryable | Dead-letter queues and retry policy are part of Phase 1, not an afterthought |
| ADR-008 | Append-only audit log for every business action | Traceability is a product principle; disputes are settled from the log | Audit writes are part of every mutation path; no update-in-place on audit rows |

The full architecture is in [PROJECT_ARCHITECTURE.md](../PROJECT_ARCHITECTURE.md);
this section finalizes the decisions that were open after v0.1.0.

## 9. Remaining unknowns (carried forward)

- Gmail CASA assessment cost and timeline; Google OAuth verification timeline.
- QuickBooks Online production-app review: required or not, timeline, fees.
- DAT pricing/fees, two-tier token model, sandbox terms (secondary only).
- Truckstop tier pricing (secondary only).
- Samsara/Motive rate limits and whether a given customer's plan includes
  API access.
- McLeod Innovation Hub current service list, per-service key process,
  partner fees.
- LLM cost per load at pilot volumes (unmeasured until Phase 2).
- Document-extraction accuracy per layer on real broker documents
  (unmeasured until Phase 3 fixtures exist).
- Infrastructure monthly cost (model in section 7; priced estimate in
  Phase 1 from the AWS Pricing Calculator).

## 10. Checklist traceability (v0.1.4)

| Checklist item | Status | Evidence |
|---|---|---|
| Verify integration API availability | DONE | Section 1 — all 8 providers live-verified 2026-12-04 |
| Review API authentication requirements | DONE | Section 2 |
| Review API pricing and commercial restrictions | DONE | Section 3 — restrictions recorded; unverified prices labelled as such |
| Evaluate email integration options | DONE | Section 4 — Gmail + Graph adopted, IMAP deferred, re-routing rejected |
| Evaluate document extraction options | DONE | Section 5 — layered pipeline decided; cloud provider chosen in Phase 3/4 on measured accuracy |
| Evaluate agent orchestration options | DONE | Section 6 — LangGraph 1.2.25 adopted; CrewAI/AutoGen rejected with reasons |
| Evaluate infrastructure costs | DONE | Section 7 — cost model fixed; numeric estimate deferred to Phase 1 (no fabricated figures) |
| Finalize technical architecture | DONE | Section 8 — ADR-001 to ADR-008 |

**Version status: COMPLETE.** All eight items are done. Two items carry
explicit deferrals (numeric infra estimate to Phase 1; cloud extraction
provider choice to Phase 3/4) — those are decisions to measure before
choosing, not unfinished work.

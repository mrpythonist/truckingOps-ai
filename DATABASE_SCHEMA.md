# Database Schema

Status: **IMPLEMENTED, Phase 1 (2026-12-04). Migrations 001–010 applied on real PostgreSQL 16; see `db/migrations/`. This document is the design that Phase 1 migrations implemented. If the implementation diverges from this document, the document must be updated in the same change.**

## 1. Principles

- **PostgreSQL** is the primary store. All business records live here; documents live in S3-compatible object storage, with only metadata in the database.
- **One tenant column everywhere.** Every tenant-owned row carries `organization_id`. There are no tenant-owned tables without it.
- **Normalized.** No duplicated business facts across tables; references are foreign keys, not copied strings, except for explicit denormalized snapshots (for example, the rate total stored on an invoice draft at approval time) which are labelled as snapshots and never treated as the source of truth.
- **Transactional integrity.** A load and its stops, a draft and its approval record, an invoice and its line items are created in one transaction or not at all.
- **Idempotency keys.** Every externally triggered record carries one, with a unique constraint, so a retried webhook or email cannot create a duplicate.
- **Soft deletion where appropriate.** Business records that may be referenced by invoices, audit logs, or compliance records are soft-deleted (`deleted_at`) rather than hard-deleted. Truly ephemeral records (old job payloads) may be hard-deleted by retention jobs.
- **Timestamps on everything.** `created_at` and `updated_at` on every table, plus domain timestamps (`approved_at`, `submitted_at`, `paid_at`) where the business cares about the moment.
- **Migrations only.** Schema changes go through versioned migration files. No manual `ALTER TABLE` on a shared environment, no editing a migration that has already run in production.

## 2. Tenant isolation: app-enforced scoping (with RLS evaluated before production)

**Decision for Phase 1: app-enforced tenant scoping.**

Every query from the API and the agent service includes `WHERE organization_id = :current_org`. The tenant is resolved once per request from the authenticated session, never from a client-supplied parameter, and a shared query helper (or repository layer) makes it impossible to issue a tenant query without the filter. Tests assert this: a test that reads another tenant's load by ID must fail.

Row-level security (RLS) in PostgreSQL is the stronger guarantee and is the right long-term direction, but it is deferred deliberately: RLS interacts with connection pooling, background jobs, migrations, and the agent service's service-account access in ways that are easy to get subtly wrong under schedule pressure. The plan is to evaluate RLS before the first production pilot, with a dedicated test pass that enables it in staging and proves no legitimate query breaks and no cross-tenant query succeeds. Until then, app-enforced scoping plus tests is the documented control, and this document says so plainly rather than claiming RLS exists.

Additional isolation rules:

- Integration credentials are encrypted per organization and are never readable by another tenant's session.
- Object storage keys are prefixed by organization ID.
- Agent executions are scoped to one organization; a run cannot read another tenant's data even if prompted to.
- Platform administrators can view tenants only through an audited admin path, and every admin read of tenant data is written to the audit log.

## 3. Conventions

- Primary keys: UUIDs (`gen_random_uuid()`), except where a natural key is genuinely stable (none in v1).
- Foreign keys: always declared, with explicit `ON DELETE` behavior. Deleting an organization is a soft delete plus a retention workflow, never a cascade that wipes business history.
- Enums: PostgreSQL enums for stable, small sets (load status, invoice status, approval decision, exception status). Free-text or fast-changing sets use lookup tables.
- Money: integer minor units (cents) plus a currency code, never floating point. `amount_cents INTEGER NOT NULL`, `currency CHAR(3) NOT NULL DEFAULT 'USD'`.
- JSON: used only for genuinely schemaless data (agent tool arguments, LLM structured output snapshots, webhook payloads). Business facts that are queried or reported on are columns, not JSON.
- Indexes: declared below per table. As a rule, index every foreign key, every status column used in list queries, and every column used in a unique constraint.

## 4. Tables

### 4.1 Platform and tenancy

**organizations**

The tenant. One row per carrier customer.

- `id UUID PK`, `name TEXT NOT NULL`, `legal_name TEXT`, `mc_number TEXT`, `dot_number TEXT`, `address JSONB` (structured address), `phone TEXT`, `email TEXT`, `timezone TEXT NOT NULL DEFAULT 'America/Chicago'`, `status TEXT NOT NULL DEFAULT 'active'` (active, suspended, cancelled), `onboarding_status TEXT NOT NULL DEFAULT 'pending'`, `created_at`, `updated_at`, `deleted_at`.
- Unique: `mc_number` where not null; `dot_number` where not null.
- Index: `status`.

**users**

A person who can sign in. A user belongs to one organization in v1 (multi-organization membership is a future extension, not a v1 feature).

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `email CITEXT NOT NULL`, `password_hash TEXT NOT NULL` (argon2 or bcrypt; never plaintext), `first_name TEXT`, `last_name TEXT`, `role_id UUID NOT NULL FK roles`, `status TEXT NOT NULL DEFAULT 'active'` (active, invited, suspended), `last_login_at TIMESTAMPTZ`, `failed_login_attempts INTEGER NOT NULL DEFAULT 0`, `locked_until TIMESTAMPTZ` (added v0.9.6 — failed-login lockout), `created_at`, `updated_at`, `deleted_at`.
- Unique: `(organization_id, email)`. Index: `organization_id`, `email`.

**roles**

- `id UUID PK`, `organization_id UUID FK organizations NULL` (NULL means a platform-wide seed role; non-NULL means a tenant-customized role), `name TEXT NOT NULL` (Owner, Dispatcher, Office/AR Clerk, Safety, Platform Admin), `description TEXT`, `created_at`, `updated_at`.
- Unique: `(organization_id, name)` where organization is not null; platform roles are seeded, not user-created, in v1.

**permissions**

- `id UUID PK`, `key TEXT NOT NULL UNIQUE` (for example `loads:approve`, `invoices:submit`, `integrations:manage`, `agents:configure`), `description TEXT`, `created_at`.
- Seeded in migrations. Application code checks permission keys, not role names.

**role_permissions** (join)

- `role_id UUID FK roles`, `permission_id UUID FK permissions`, PK `(role_id, permission_id)`.

### 4.2 Fleet

**fleets**

A carrier may run more than one fleet or division.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `name TEXT NOT NULL`, `created_at`, `updated_at`, `deleted_at`.
- Index: `organization_id`.

**trucks**

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `fleet_id UUID FK fleets`, `unit_number TEXT NOT NULL`, `vin TEXT`, `make TEXT`, `model TEXT`, `year INT`, `license_plate TEXT`, `status TEXT NOT NULL DEFAULT 'active'` (active, maintenance, out_of_service, retired), `created_at`, `updated_at`, `deleted_at`.
- Unique: `(organization_id, unit_number)`. Index: `organization_id`, `status`.

**trailers**

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `fleet_id UUID FK fleets`, `unit_number TEXT NOT NULL`, `trailer_type TEXT` (dry van, reefer, flatbed, step deck, other), `status TEXT NOT NULL DEFAULT 'active'`, `created_at`, `updated_at`, `deleted_at`.
- Unique: `(organization_id, unit_number)`.

**drivers**

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `first_name TEXT NOT NULL`, `last_name TEXT NOT NULL`, `email TEXT`, `phone TEXT`, `cdl_number TEXT`, `cdl_state CHAR(2)`, `cdl_expiry DATE`, `medical_cert_expiry DATE`, `status TEXT NOT NULL DEFAULT 'active'` (active, inactive, on_leave), `created_at`, `updated_at`, `deleted_at`.
- Index: `organization_id`, `medical_cert_expiry`, `cdl_expiry` (these drive compliance flags; see Agent G).
- Note: driver qualification documents themselves are rows in `documents`, linked to the driver. Expiry dates here are cached from the latest document for query convenience and must be refreshed when a document changes; the document is the source of truth.

### 4.3 Commercial parties

**brokers**

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `name TEXT NOT NULL`, `mc_number TEXT`, `email TEXT`, `phone TEXT`, `billing_email TEXT`, `payment_terms_days INT DEFAULT 30`, `quick_pay_terms TEXT`, `factoring_notes TEXT`, `created_at`, `updated_at`, `deleted_at`.
- Index: `organization_id`, `mc_number`.

**customers** (shippers and receivers the carrier works for directly, as distinct from brokers)

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `name TEXT NOT NULL`, `contact_name TEXT`, `email TEXT`, `phone TEXT`, `billing_email TEXT`, `payment_terms_days INT DEFAULT 30`, `created_at`, `updated_at`, `deleted_at`.
- Index: `organization_id`.

### 4.4 Loads

**loads**

The central entity. One row per booked load.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `broker_id UUID FK brokers`, `customer_id UUID FK customers`, `driver_id UUID FK drivers`, `truck_id UUID FK trucks`, `trailer_id UUID FK trailers`, `load_number TEXT` (broker load reference), `status TEXT NOT NULL DEFAULT 'draft'` (draft, pending_approval, approved, dispatched, picked_up, in_transit, delivered, invoiced, paid, cancelled, exception), `equipment_type TEXT`, `commodity TEXT`, `weight_lbs INT`, `pieces INT`, `pickup_date TIMESTAMPTZ`, `delivery_date TIMESTAMPTZ`, `line_haul_cents INT`, `fuel_surcharge_cents INT`, `accessorial_cents INT`, `total_rate_cents INT`, `currency CHAR(3) DEFAULT 'USD'`, `payment_terms_days INT`, `source_message_id TEXT` (email or webhook that created it), `idempotency_key TEXT NOT NULL`, `created_by UUID FK users`, `approved_by UUID FK users`, `approved_at TIMESTAMPTZ`, `created_at`, `updated_at`, `deleted_at`.
- Unique: `idempotency_key`. Index: `organization_id`, `status`, `broker_id`, `driver_id`, `pickup_date`, `delivery_date`, `load_number`.
- Duplicate detection is a query over `(broker_id, load_number)`, `(broker_id, pickup/delivery dates, origin/destination)`, and rate-confirmation document hash; see Agent A in [AGENT_SPECIFICATIONS.md](AGENT_SPECIFICATIONS.md). The unique constraint on the idempotency key stops technical duplicates; the business rule stops logical duplicates.

**load_stops**

One row per pickup or delivery stop, ordered.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `load_id UUID NOT NULL FK loads`, `stop_type TEXT NOT NULL` (pickup, delivery), `sequence INT NOT NULL`, `name TEXT`, `address JSONB NOT NULL`, `appointment_at TIMESTAMPTZ`, `arrived_at TIMESTAMPTZ`, `departed_at TIMESTAMPTZ`, `reference_numbers JSONB` (PO, BOL, shipment refs), `notes TEXT`, `created_at`, `updated_at`.
- Unique: `(load_id, stop_type, sequence)`. Index: `load_id`.

**rate_confirmations**

The agreed terms for a load, as extracted from the rate confirmation document. This is the billing source of truth for the rate.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `load_id UUID NOT NULL FK loads`, `document_id UUID FK documents`, `broker_id UUID FK brokers`, `rate_con_number TEXT`, `line_haul_cents INT NOT NULL`, `fuel_surcharge_cents INT DEFAULT 0`, `accessorial_cents INT DEFAULT 0`, `total_rate_cents INT NOT NULL`, `currency CHAR(3) DEFAULT 'USD'`, `payment_terms_days INT`, `billing_email TEXT`, `billing_instructions TEXT`, `version INT NOT NULL DEFAULT 1`, `is_current BOOLEAN NOT NULL DEFAULT TRUE`, `extracted_at TIMESTAMPTZ`, `created_at`, `updated_at`.
- Rule: when a revised rate confirmation arrives, the old row is kept with `is_current = FALSE` and a new row is created with `version + 1`. The old version is never overwritten. A revised rate confirmation never silently replaces the booked rate; it creates an exception or a new approval.
- Index: `load_id`, `is_current`.

### 4.5 Documents

**documents**

Metadata for every file. The file itself is in object storage.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `load_id UUID FK loads`, `driver_id UUID FK drivers`, `truck_id UUID FK trucks`, `type TEXT NOT NULL` (rate_confirmation, bol, pod, invoice, lumper_receipt, scale_ticket, detention_approval, other), `original_filename TEXT NOT NULL`, `storage_key TEXT NOT NULL`, `mime_type TEXT`, `size_bytes BIGINT`, `sha256 TEXT NOT NULL`, `source TEXT NOT NULL` (email, upload, integration, driver_app), `source_message_id TEXT`, `malware_scan_status TEXT NOT NULL DEFAULT 'pending'` (pending, clean, infected, failed), `current_version INTEGER NOT NULL DEFAULT 1` (added v0.5.0), `retain_until TIMESTAMPTZ` (added v0.5.0), `created_by UUID FK users`, `created_at`, `updated_at`, `deleted_at`.
- Unique: `(organization_id, sha256)` is not enforced globally because the same file may legitimately attach to two loads; duplicates are detected at the load-matching level, not the storage level. Index: `organization_id`, `load_id`, `type`, `sha256`, `source_message_id`.

**document_versions** (added v0.5.0, migration 020)

One row per uploaded version of a document; the documents row points at
the current version. Old versions stay retrievable until purge.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `document_id UUID NOT NULL FK documents ON DELETE CASCADE`, `version INTEGER NOT NULL`, `storage_key TEXT NOT NULL`, `sha256 TEXT NOT NULL`, `size_bytes BIGINT`, `mime_type TEXT`, `supersede_reason TEXT`, `created_by UUID FK users`, `created_at`.
- Unique: `(document_id, version)`. Index: `document_id`, `organization_id`.

**document_retention_policies** (added v0.5.0, migration 020)

One policy per organization and document type (`all` covers every type).

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `document_type TEXT NOT NULL` (all or a document type), `retention_days INTEGER NOT NULL`, `action TEXT NOT NULL` (soft_delete, purge), `created_by UUID FK users`, `created_at`, `updated_at`.
- Unique: `(organization_id, document_type)`. Index: `organization_id`.

**document_classifications** (added v0.5.1, migration 021; `secondary_types` added v0.5.3, migration 023)

One row per classification run (rules-based, or manual correction); the latest row is the current verdict.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `document_id UUID NOT NULL FK documents ON DELETE CASCADE`, `type TEXT NOT NULL` (rate_confirmation, bol, pod, invoice, lumper_receipt, scale_ticket, detention_approval, other, unknown), `confidence NUMERIC(4,3) NOT NULL`, `method TEXT NOT NULL` (rules, manual), `signals JSONB NOT NULL`, `scores JSONB NOT NULL`, `secondary_types TEXT[] NOT NULL DEFAULT '{}'` (other types that cleared the threshold; a signed BOL carries `pod`), `previous_type TEXT`, `created_by UUID FK users`, `created_at`.
- Index: `document_id`, `organization_id`.

**document_matches** (added v0.5.3, migration 022)

One row per document: a document belongs to at most one load.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `document_id UUID NOT NULL FK documents ON DELETE CASCADE`, `load_id UUID NOT NULL FK loads ON DELETE CASCADE`, `match_method TEXT NOT NULL` (exact_load_number, manual), `confidence NUMERIC(4,3) NOT NULL DEFAULT 1.0`, `matched_by UUID FK users`, `created_at`.
- Unique: `(organization_id, document_id)`. Index: `load_id`.

**document_discrepancies** (added v0.5.3, migration 022)

Human work items surfaced by matching. Each type opens at most one open row per document + load.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `document_id UUID FK documents ON DELETE CASCADE`, `load_id UUID FK loads ON DELETE CASCADE`, `type TEXT NOT NULL` (wrong_load, ambiguous_load_number, duplicate, missing_signature, missing_page, amount_mismatch, missing_pod, incomplete_paperwork), `severity TEXT NOT NULL` (error, warning), `status TEXT NOT NULL DEFAULT 'open'` (open, resolved, dismissed), `details JSONB NOT NULL`, `created_by UUID FK users`, `resolved_by UUID FK users`, `created_at`, `resolved_at`.
- Index: `organization_id`, `load_id`, `status`, `document_id`.

**document_collection_tasks** (added v0.5.4, migration 024)

One task per missing required document on a load, with a prepared
follow-up message (draft until approved; nothing is sent by the
system).

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `load_id UUID NOT NULL FK loads ON DELETE CASCADE`, `discrepancy_id UUID FK document_discrepancies ON DELETE SET NULL`, `document_type TEXT NOT NULL` (rate_confirmation, bol, pod, invoice), `assignee_type TEXT NOT NULL` (driver, broker, office), `assignee_id UUID`, `assignee_label TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'open'` (open, in_progress, waiting, completed, cancelled), `message_draft TEXT NOT NULL`, `message_status TEXT NOT NULL DEFAULT 'draft'` (draft, approved), `source TEXT NOT NULL DEFAULT 'auto'` (auto, manual), `due_at TIMESTAMPTZ NOT NULL`, `created_by UUID FK users`, `completed_by UUID FK users`, `created_at`, `updated_at`, `completed_at`.
- Index: `load_id`, `organization_id`, `status`, `(assignee_type, assignee_id)`.

**document_extractions**

Structured data extracted from a document, plus the evidence for it.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `document_id UUID NOT NULL FK documents`, `agent_execution_id UUID FK agent_executions`, `extracted_data JSONB NOT NULL` (validated against the Pydantic schema for the document type), `field_confidence JSONB` (per-field confidence and source span), `status TEXT NOT NULL DEFAULT 'pending'` (pending, validated, needs_review, rejected), `reviewed_by UUID FK users`, `created_at`, `updated_at`.
- Index: `document_id`, `status`.
- The extraction is a proposal. The validated load or invoice fields are the record; the extraction row is the evidence trail.

### 4.6 Billing

**invoices**

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `load_id UUID NOT NULL FK loads`, `rate_confirmation_id UUID FK rate_confirmations`, `broker_id UUID FK brokers`, `customer_id UUID FK customers`, `invoice_number TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'draft'` (draft, pending_approval, approved, submitted, sent, due, overdue, paid, disputed, void), `line_haul_cents INT NOT NULL`, `fuel_surcharge_cents INT DEFAULT 0`, `accessorial_cents INT DEFAULT 0`, `total_cents INT NOT NULL`, `currency CHAR(3) DEFAULT 'USD'`, `issue_date DATE`, `due_date DATE`, `submitted_at TIMESTAMPTZ`, `submitted_via TEXT` (quickbooks, email, factoring, manual), `external_invoice_id TEXT` (QuickBooks ID where applicable), `factor_id TEXT` (factoring company reference where assigned), `idempotency_key TEXT NOT NULL`, `created_by UUID FK users`, `approved_by UUID FK users`, `approved_at TIMESTAMPTZ`, `created_at`, `updated_at`, `deleted_at`.
- Unique: `(organization_id, invoice_number)`, `idempotency_key`. Index: `organization_id`, `status`, `load_id`, `due_date`, `broker_id`.
- Line items are separate rows (see below) so each accessorial is its own line, as a real trucking invoice requires.

**invoice_line_items**

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `invoice_id UUID NOT NULL FK invoices`, `description TEXT NOT NULL`, `category TEXT NOT NULL` (line_haul, fuel_surcharge, detention, lumper, layover, tonu, extra_stop, other), `amount_cents INT NOT NULL`, `supporting_document_id UUID FK documents`, `created_at`, `updated_at`.
- Index: `invoice_id`.

**payments**

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `invoice_id UUID NOT NULL FK invoices`, `amount_cents INT NOT NULL`, `currency CHAR(3) DEFAULT 'USD'`, `payment_date DATE`, `method TEXT` (ach, check, wire, factoring, quick_pay, other), `reference TEXT`, `status TEXT NOT NULL DEFAULT 'received'` (received, pending, disputed, returned), `created_at`, `updated_at`.
- Index: `invoice_id`, `payment_date`.

### 4.7 Integrations

**integrations**

One row per connected external system per organization.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `provider TEXT NOT NULL` (gmail, outlook, quickbooks, samsara, motive, webhook, mcleod, dat, truckstop), `status TEXT NOT NULL DEFAULT 'disconnected'` (connected, disconnected, error, needs_reauth), `configuration JSONB` (non-secret settings: mailbox, sync scope, webhook URL), `last_sync_at TIMESTAMPTZ`, `last_error TEXT`, `created_at`, `updated_at`, `deleted_at`.
- Unique: `(organization_id, provider)` for providers that allow one connection per tenant in v1; multi-connection support (two Gmail mailboxes) is a later extension.
- Index: `organization_id`, `provider`, `status`.

**integration_credentials**

Secrets for one integration. Separated from `integrations` so credential rows can have stricter access and rotation.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `integration_id UUID NOT NULL FK integrations`, `access_token_encrypted TEXT`, `refresh_token_encrypted TEXT`, `token_expires_at TIMESTAMPTZ`, `scopes TEXT[]`, `external_account_id TEXT`, `created_at`, `updated_at`.
- Tokens are encrypted with a key from the secrets manager (envelope encryption). Plaintext tokens never appear in logs, and this table is never selected by the frontend API.
- Index: `integration_id`.

### 4.8 Agents and workflows

**agents**

The catalog of available agents, seeded by the platform.

- `id UUID PK`, `key TEXT NOT NULL UNIQUE` (load_intake, document_management, load_tracking, broker_communication, invoice_automation, payment_follow_up, compliance_monitoring, operations_intelligence), `name TEXT NOT NULL`, `description TEXT`, `default_enabled BOOLEAN NOT NULL DEFAULT TRUE`, `created_at`, `updated_at`.

**agent_versions**

- `id UUID PK`, `agent_id UUID NOT NULL FK agents`, `version TEXT NOT NULL` (semver), `graph_definition JSONB` (node/edge definition or a reference to the code version), `model TEXT`, `prompt_version TEXT`, `is_current BOOLEAN NOT NULL DEFAULT FALSE`, `released_at TIMESTAMPTZ`, `created_at`.
- Unique: `(agent_id, version)`. Only one current version per agent.

**agent_executions**

One row per agent run.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `agent_id UUID NOT NULL FK agents`, `agent_version_id UUID FK agent_versions`, `workflow_execution_id UUID FK workflow_executions`, `load_id UUID FK loads`, `thread_id TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'running'` (running, awaiting_approval, completed, failed, cancelled, timed_out), `input JSONB`, `output JSONB`, `steps_used INT`, `tokens_in INT`, `tokens_out INT`, `estimated_cost_cents INT`, `started_at TIMESTAMPTZ`, `ended_at TIMESTAMPTZ`, `error TEXT`, `created_at`, `updated_at`.
- Index: `organization_id`, `agent_id`, `load_id`, `thread_id`, `status`, `started_at`.

**workflows**

Named workflow definitions (load intake, invoice preparation, payment follow-up, and so on).

- `id UUID PK`, `key TEXT NOT NULL UNIQUE`, `name TEXT NOT NULL`, `description TEXT`, `definition JSONB`, `created_at`, `updated_at`.

**workflow_executions**

One row per run of a workflow for one load or invoice.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `workflow_id UUID NOT NULL FK workflows`, `load_id UUID FK loads`, `invoice_id UUID FK invoices`, `status TEXT NOT NULL DEFAULT 'running'` (running, awaiting_approval, completed, failed, cancelled, exception), `current_state TEXT`, `idempotency_key TEXT`, `started_at TIMESTAMPTZ`, `ended_at TIMESTAMPTZ`, `created_at`, `updated_at`.
- Unique: `idempotency_key` where not null. Index: `organization_id`, `status`, `load_id`.

### 4.9 Approvals, exceptions, notifications, audit

**approvals**

One row per human decision. This is the approval record the business depends on.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `subject_type TEXT NOT NULL` (load_draft, invoice_draft, outbound_email, broker_communication, invoice_submission, load_change), `subject_id UUID NOT NULL`, `workflow_execution_id UUID FK workflow_executions`, `agent_execution_id UUID FK agent_executions`, `requested_by TEXT NOT NULL` (agent key or user), `payload JSONB NOT NULL` (the exact draft or tool call proposed), `payload_version INT NOT NULL DEFAULT 1`, `status TEXT NOT NULL DEFAULT 'pending'` (pending, approved, edited, rejected), `decided_by UUID FK users`, `decision TEXT`, `edits JSONB`, `decided_at TIMESTAMPTZ`, `created_at`, `updated_at`.
- Index: `organization_id`, `status`, `subject_type`, `subject_id`.
- Rule: an approval is for a specific payload version. Editing the draft creates a new approval request; an old approval never silently covers a changed payload.

**exceptions**

Anything the platform cannot resolve on its own.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `load_id UUID FK loads`, `invoice_id UUID FK invoices`, `document_id UUID FK documents`, `workflow_execution_id UUID FK workflow_executions`, `type TEXT NOT NULL` (missing_field, duplicate_candidate, rate_mismatch, missing_document, document_mismatch, overdue_invoice, compliance_flag, integration_error, agent_error, approval_rejected), `severity TEXT NOT NULL DEFAULT 'medium'` (low, medium, high), `status TEXT NOT NULL DEFAULT 'open'` (open, in_review, resolved, dismissed), `title TEXT NOT NULL`, `detail JSONB`, `assigned_to UUID FK users`, `resolved_by UUID FK users`, `resolved_at TIMESTAMPTZ`, `created_at`, `updated_at`.
- Index: `organization_id`, `status`, `type`, `load_id`, `severity`.

**notifications**

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `user_id UUID FK users`, `type TEXT NOT NULL`, `title TEXT NOT NULL`, `body TEXT`, `link TEXT`, `read_at TIMESTAMPTZ`, `created_at`.
- Index: `organization_id`, `user_id`, `read_at`.

**audit_logs**

Append-only. No updates, no deletes through the application.

- `id UUID PK`, `organization_id UUID FK organizations`, `user_id UUID FK users`, `actor_type TEXT NOT NULL` (user, agent, system, admin), `actor_id TEXT NOT NULL`, `action TEXT NOT NULL`, `subject_type TEXT`, `subject_id UUID`, `details JSONB`, `ip_address INET`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- Index: `organization_id`, `actor_id`, `action`, `subject_type`, `subject_id`, `created_at`.
- Retention: audit logs are retained for the life of the tenant plus the retention period defined in the contract; deletion is a platform-admin operation with its own audit record, not a routine cleanup.
- Enforcement (Phase 1): a database trigger rejects UPDATE and DELETE on `audit_logs` (tested in `apps/api/tests/migrations.test.ts`).

### 4.1a Authentication support tables (added in Phase 1, migration 001)

These tables were not named in the Phase 0 design; they are recorded here because the implementation added them and this document must match the implementation.

**refresh_tokens**

Opaque refresh tokens, stored as a SHA-256 hash, rotated on use.

- `id UUID PK`, `user_id UUID NOT NULL FK users`, `token_hash TEXT NOT NULL`, `expires_at TIMESTAMPTZ NOT NULL`, `revoked_at TIMESTAMPTZ`, `created_at`.
- Index: `user_id`, `token_hash`.

**email_verification_tokens**

Single-use email verification tokens, hashed, 24-hour expiry.

- `id UUID PK`, `user_id UUID NOT NULL FK users`, `token_hash TEXT NOT NULL`, `expires_at TIMESTAMPTZ NOT NULL`, `used_at TIMESTAMPTZ`, `created_at`.
- Index: `user_id`.

**password_reset_tokens**

Single-use password reset tokens, hashed, 1-hour expiry.

- `id UUID PK`, `user_id UUID NOT NULL FK users`, `token_hash TEXT NOT NULL`, `expires_at TIMESTAMPTZ NOT NULL`, `used_at TIMESTAMPTZ`, `created_at`.
- Index: `user_id`.

**idempotency_keys**

Stored idempotency keys with the original response, scoped per organization.

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `key TEXT NOT NULL`, `request_hash TEXT NOT NULL`, `response_status INT NOT NULL`, `response_body JSONB NOT NULL`, `created_at`.
- Unique: `(organization_id, key)`. Retained at least 30 days.

### 4.10 Billing and usage

**subscriptions**

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `plan TEXT NOT NULL` (starter, growth, professional, enterprise), `status TEXT NOT NULL DEFAULT 'trial'` (trial, active, past_due, cancelled), `monthly_price_cents INT`, `onboarding_fee_cents INT`, `current_period_start DATE`, `current_period_end DATE`, `created_at`, `updated_at`.
- Index: `organization_id`, `status`.

**usage_records**

One row per metered unit of work, or an aggregated daily rollup per tenant per metric (the rollup decision is a Phase 1 implementation choice; per-run rows are the safer default for auditability).

- `id UUID PK`, `organization_id UUID NOT NULL FK organizations`, `metric TEXT NOT NULL` (agent_execution, document_processed, llm_tokens, api_request, storage_gb, human_review_minutes), `quantity NUMERIC NOT NULL`, `unit_cost_cents INT`, `agent_execution_id UUID FK agent_executions`, `recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `created_at`.
- Index: `organization_id`, `metric`, `recorded_at`.

### 4.11 Marketing (added in Phase 2, migration 011)

**contact_requests**

- `id UUID PK`, `type TEXT NOT NULL` (contact, demo), `name TEXT NOT NULL`, `email TEXT NOT NULL`, `company TEXT`, `fleet_size INT` (nullable, > 0), `message TEXT`, `status TEXT NOT NULL DEFAULT 'new'` (new, contacted, closed), `created_at`, `updated_at`.
- No organization: pre-customer enquiries. Index: `status`, `created_at`.

### 4.12 Payment follow-up, compliance, intelligence, assistant, coordination (added in Phase 7, migrations 036–040)

**payment_followups** (036)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `invoice_id UUID NOT NULL FK`, `kind TEXT NOT NULL` (reminder, overdue_notice, dispute_notice, final_notice), `status TEXT NOT NULL DEFAULT 'draft'` (draft, pending_approval, approved, sent, cancelled), `scheduled_for DATE`, `recipient_email TEXT NOT NULL`, `subject TEXT NOT NULL`, `body TEXT NOT NULL`, `approved_by UUID`, `sent_at TIMESTAMPTZ`, `created_by UUID NOT NULL`, `created_at`, `updated_at`.
- Partial unique index: one open follow-up per (organization_id, invoice_id, kind) while status is draft/pending_approval/approved. `payment_dispute` added to the `exceptions.type` CHECK; `payment_followup` added to the `approvals.subject_type` CHECK. Permission: `payments:manage` (Owner + Office/AR Clerk; `payments:view` predates from migration 001).

**compliance_documents** (037)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `driver_id UUID FK`, `truck_id UUID FK`, `trailer_id UUID FK` (exactly one subject: `num_nonnulls(...) = 1`), `kind TEXT NOT NULL` (cdl, medical_certificate, drug_test, vehicle_registration, vehicle_insurance, annual_inspection, other), `document_name TEXT`, `expiry_date DATE`, `issued_date DATE`, `notes TEXT`, `created_by UUID NOT NULL`, `created_at`, `updated_at`.

**compliance_tasks** (037)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `subject_type TEXT NOT NULL` (driver, truck, trailer), `subject_id UUID NOT NULL`, `kind TEXT NOT NULL` (cdl_renewal, medical_renewal, drug_test, registration_renewal, insurance_renewal, inspection_due, dqf_review, audit_preparation), `title TEXT NOT NULL`, `due_date DATE`, `status TEXT NOT NULL DEFAULT 'open'` (open, in_progress, done, dismissed), `owner_id UUID`, `created_by UUID NOT NULL`, `created_at`, `updated_at`.
- Partial unique index: one open task per (organization_id, subject_type, subject_id, kind).

**compliance_evaluations** (037)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `flags JSONB NOT NULL`, `tasks_created INT NOT NULL DEFAULT 0`, `tasks_existing INT NOT NULL DEFAULT 0`, `drivers_checked INT`, `trucks_checked INT`, `trailers_checked INT`, `evaluated_by UUID NOT NULL`, `created_at`.

**operations_reports** (038)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `kind TEXT NOT NULL` (daily_summary, revenue, utilization, delayed_loads, missing_pod, outstanding_invoices, exceptions_summary), `period_start DATE NOT NULL`, `period_end DATE NOT NULL`, `payload JSONB NOT NULL` (always includes `computed_from: 'database'`), `generated_by UUID NOT NULL`, `created_at`, `updated_at`.
- Unique (organization_id, kind, period_start, period_end): regenerating the same kind+period replaces the snapshot. Permissions: `intelligence:view`, `intelligence:generate`.

**assistant_queries** (039)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `question TEXT NOT NULL`, `intent TEXT` (NULL when unsupported), `status TEXT NOT NULL` (answered, unsupported, rejected), `answer JSONB`, `citations JSONB` (array of `{source_table, row_id}`, capped at 100 with `citations_truncated`), `asked_by UUID NOT NULL`, `created_at`.
- Permission: `assistant:ask`.

**shared_workflow_state** (040)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `subject_type TEXT NOT NULL`, `subject_id UUID NOT NULL`, `state_key TEXT NOT NULL`, `state_value JSONB NOT NULL`, `version INT NOT NULL DEFAULT 1`, `updated_by UUID NOT NULL`, `created_at`, `updated_at`.
- Unique (organization_id, subject_type, subject_id, state_key); optimistic concurrency on `version`.

**agent_handoffs** (040)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `from_agent TEXT NOT NULL`, `to_agent TEXT NOT NULL` (CHECK from_agent <> to_agent), `subject_type TEXT NOT NULL`, `subject_id UUID NOT NULL`, `payload JSONB NOT NULL DEFAULT '{}'`, `status TEXT NOT NULL DEFAULT 'pending'` (pending, accepted, completed, failed), `created_by UUID NOT NULL`, `created_at`, `updated_at`.

**agent_tasks** (040)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `agent TEXT NOT NULL`, `subject_type TEXT NOT NULL`, `subject_id UUID NOT NULL`, `dedupe_key TEXT NOT NULL`, `payload JSONB NOT NULL DEFAULT '{}'`, `status TEXT NOT NULL DEFAULT 'pending'` (pending, claimed, completed, failed), `claimed_by UUID`, `created_by UUID NOT NULL`, `created_at`, `updated_at`.
- Unique (organization_id, dedupe_key); claim is an atomic `UPDATE ... WHERE status = 'pending'`.

**exception_routes** (040)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `exception_type TEXT NOT NULL`, `role_id UUID FK`, `user_id UUID FK` (CHECK role_id OR user_id NOT NULL), `is_default BOOLEAN NOT NULL DEFAULT false`, `created_at`, `updated_at`.
- Unique (organization_id, exception_type); partial unique index for one default route per organization. Permissions: `coordination:view`, `coordination:manage`.

**workflow_executions.recovered_from_id** (040)

- `recovered_from_id UUID FK → workflow_executions.id` (nullable): a recovery creates a NEW running execution linked to the failed one; the original stays failed.

### 4.13 Customer onboarding, service management, subscription billing, usage and costs, customer support (added in Phase 8, migrations 041–045)

**onboarding_checklists** (041)

- `id UUID PK`, `organization_id UUID NOT NULL FK` (unique: one checklist per organization), `status TEXT NOT NULL DEFAULT 'pending'` (pending, in_progress, complete), `started_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `completed_at TIMESTAMPTZ`, `created_at`, `updated_at`.

**onboarding_checklist_items** (041)

- `id UUID PK`, `checklist_id UUID NOT NULL FK → onboarding_checklists.id` (CASCADE), `step_key TEXT NOT NULL` (registration, organization_setup, fleet_setup, user_invitations, integration_onboarding, agent_configuration, approval_policy_setup, initial_data_sync, readiness_review), `title TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'pending'` (pending, complete, skipped), `completed_by UUID FK`, `completed_at TIMESTAMPTZ`, `created_at`, `updated_at`.
- Unique (checklist_id, step_key). Permissions: `onboarding:view`, `onboarding:manage`.

**user_invitations** (041)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `email CITEXT NOT NULL`, `role_id UUID NOT NULL FK`, `token_hash TEXT NOT NULL` (SHA-256 of a 64-hex token; the token itself is never stored), `status TEXT NOT NULL DEFAULT 'pending'` (pending, accepted, expired, revoked), `invited_by UUID FK`, `expires_at TIMESTAMPTZ NOT NULL` (7 days), `accepted_user_id UUID FK`, `created_at`, `updated_at`.
- Partial unique index: one pending invitation per (organization_id, email).

**organizations.onboarding_status** — already existed (migration 001); v0.9.0 flips it to `complete` only when the `readiness_review` step completes.

**service_configs** (042)

- `id UUID PK`, `organization_id UUID NOT NULL FK` (unique: one config per organization), `supervision_queue TEXT NOT NULL DEFAULT 'shared'` (shared, priority, dedicated — the plan tier), `sla_response_hours INT NOT NULL DEFAULT 24`, `sla_resolution_hours INT NOT NULL DEFAULT 72`, `escalation_contact_email TEXT`, `notes TEXT`, `updated_by UUID FK`, `created_at`, `updated_at`.
- Plan-derived defaults on first read: Starter shared 24h/72h, Growth shared 8h/48h, Professional priority 4h/24h, Enterprise dedicated 1h/8h.

**supervision_assignments** (042)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `subject_type TEXT NOT NULL` (exception, approval, support_ticket, payment_followup, compliance_task, load, invoice), `subject_id UUID NOT NULL`, `queue TEXT NOT NULL DEFAULT 'shared'` (shared, priority, dedicated), `assigned_to UUID FK` (must hold the Platform Admin role), `status TEXT NOT NULL DEFAULT 'pending'` (pending, assigned, in_progress, resolved — resolved is terminal), `notes TEXT`, `created_by UUID NOT NULL`, `assigned_at TIMESTAMPTZ`, `resolved_at TIMESTAMPTZ`, `created_at`, `updated_at`.
- Partial unique index: one open assignment per (organization_id, subject_type, subject_id) while status is pending/assigned/in_progress; a second create returns the existing row.

**sla_events** (042)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `subject_type TEXT NOT NULL` (same seven values), `subject_id UUID NOT NULL`, `kind TEXT NOT NULL` (response, resolution), `target_at TIMESTAMPTZ NOT NULL`, `breached_at TIMESTAMPTZ` (the target instant when nothing was recorded), `status TEXT NOT NULL DEFAULT 'open'` (open, met, breached), `created_at`, `updated_at`.
- Unique (organization_id, subject_type, subject_id, kind).

**support_tickets.category** (042)

- `category TEXT` (NULL or general, onboarding, integration, billing, incident, feedback): added for the v0.9.1 support history and the v0.9.4 support center. Permissions: `service:view`, `service:manage`.

**pricing_plans** (043)

- `key TEXT PRIMARY KEY` (starter, growth, professional, enterprise), `name TEXT NOT NULL`, `monthly_price_cents INT` (NULL for Enterprise — custom, not yet priced), `loads_included INT` (NULL for Enterprise), `email_accounts INT`, `features JSONB NOT NULL DEFAULT '[]'`, `overage_cents_per_load INT` (NULL until a pilot measures cost per load), `active BOOLEAN NOT NULL DEFAULT TRUE`, `created_at`, `updated_at`.
- Seeded with the four hypothesis tiers from PRICING_MODEL.md; prices are hypotheses, never market rates. The onboarding fee lives on `subscriptions.onboarding_fee_cents` (009), not on the plan.

**subscriptions.provider_*** (043)

- `subscriptions` gains `provider TEXT NOT NULL DEFAULT 'stripe_mock'`, `provider_customer_id TEXT`, `provider_subscription_id TEXT`, `trial_ends_at TIMESTAMPTZ`, `cancel_at_period_end BOOLEAN NOT NULL DEFAULT false`, `cancelled_at TIMESTAMPTZ`, `dunning_attempts INT NOT NULL DEFAULT 0`, `next_retry_at TIMESTAMPTZ`. Provider ids are deterministic mock ids (`cus_mock_…`, `sub_mock_…`); no live Stripe is wired.

**billing_invoices** (043)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `subscription_id UUID FK`, `number TEXT NOT NULL` (`BILL-0001…` per organization), `period_start DATE NOT NULL`, `period_end DATE NOT NULL`, `subtotal_cents INT NOT NULL`, `overage_cents INT NOT NULL DEFAULT 0`, `onboarding_cents INT NOT NULL DEFAULT 0`, `total_cents INT NOT NULL`, `overage_unpriced BOOLEAN NOT NULL DEFAULT FALSE`, `status TEXT NOT NULL DEFAULT 'draft'` (draft, issued, paid, failed, void), `due_date DATE` (period end + 14 days), `paid_at TIMESTAMPTZ`, `created_at`, `updated_at`.
- Unique (organization_id, subscription_id, period_start, period_end): one invoice per subscription + period.

**billing_invoice_lines** (043)

- `id UUID PK`, `billing_invoice_id UUID NOT NULL FK` (CASCADE), `description TEXT NOT NULL`, `kind TEXT NOT NULL` (subscription, overage, onboarding, adjustment), `quantity NUMERIC NOT NULL`, `unit_cents INT`, `amount_cents INT NOT NULL`, `created_at`.

**billing_payments** (043)

- `id UUID PK`, `billing_invoice_id UUID NOT NULL FK` (CASCADE), `amount_cents INT NOT NULL`, `status TEXT NOT NULL DEFAULT 'pending'` (pending, succeeded, failed), `provider_reference TEXT` (deterministic mock `ch_mock_…`), `failure_reason TEXT`, `attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `created_at`.
- Permissions: `billing:view`, `billing:manage`.

**cost_rates** (044)

- `metric TEXT NOT NULL PRIMARY KEY` (agent_execution, document_processed, llm_tokens, api_request, storage_gb, human_review_minutes), `unit_cost_cents INT` (NULL = not yet measured — never an invented number), `currency CHAR(3) NOT NULL DEFAULT 'USD'`, `effective_from DATE NOT NULL DEFAULT CURRENT_DATE`, `set_by UUID`, `created_at`, `updated_at`.
- Seeded with all six metrics at NULL.

**usage_limits** (044)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `metric TEXT NOT NULL`, `limit_quantity NUMERIC NOT NULL`, `period TEXT NOT NULL DEFAULT 'month'` (CHECK period = 'month'), `alert_at_percent INT NOT NULL DEFAULT 80` (1–100), `created_by UUID`, `created_at`, `updated_at`.
- Unique (organization_id, metric, period). Limits are reporting thresholds, never hard blocks.

**cost_alerts** (044)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `metric TEXT NOT NULL`, `threshold_cents INT NOT NULL`, `usage_cents INT NOT NULL DEFAULT 0` (current month's priced cost), `status TEXT NOT NULL DEFAULT 'active'` (active, triggered, acknowledged), `triggered_at TIMESTAMPTZ`, `acknowledged_by UUID`, `acknowledged_at TIMESTAMPTZ`, `created_at`, `updated_at`.
- Permissions: `usage:view`, `usage:manage`. Metering reads `usage_records` (009); one `agent_execution` row per agent execution, deduped on `agent_execution_id`.

**kb_articles** (045)

- `id UUID PK`, `slug TEXT NOT NULL UNIQUE`, `title TEXT NOT NULL`, `body TEXT NOT NULL`, `category TEXT NOT NULL DEFAULT 'general'` (general, onboarding, integration, billing, incident, feedback), `status TEXT NOT NULL DEFAULT 'draft'` (draft, published), `created_by UUID FK`, `published_at TIMESTAMPTZ`, `created_at`, `updated_at`.
- No articles are seeded; drafts are invisible publicly.

**customer_feedback** (045)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `user_id UUID FK`, `type TEXT NOT NULL` (feature_request, bug_report, general), `subject TEXT NOT NULL`, `body TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'new'` (new, reviewed, planned, shipped, declined), `admin_note TEXT`, `created_at`, `updated_at`.

**service_incidents** (045)

- `id UUID PK`, `title TEXT NOT NULL`, `description TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'investigating'` (investigating, identified, monitoring, resolved), `severity TEXT NOT NULL DEFAULT 'minor'` (minor, major, critical), `started_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `resolved_at TIMESTAMPTZ` (set on resolve, cleared on reopen), `created_by UUID FK`, `created_at`, `updated_at`.

**service_incident_updates** (045)

- `id UUID PK`, `incident_id UUID NOT NULL FK → service_incidents.id` (CASCADE), `body TEXT NOT NULL`, `status_at_time TEXT NOT NULL` (the incident status when the update was posted), `created_by UUID FK`, `created_at`.
- No incidents are seeded; an empty status page means "no incident recorded".

### 4.14 Commercial launch (added in Phase 10, migrations 048–051)

**launch_conditions** (048)

- `id UUID PK`, `key TEXT NOT NULL UNIQUE` (production_host, production_secrets, domain_tls, storage_scanner, alerting, ci_workflows, pilot_customer, lawyer_review, gmail_casa_qbo), `title TEXT NOT NULL`, `description TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'open'` (open, met, waived, blocked), `evidence TEXT`, `decided_by UUID FK`, `decided_at TIMESTAMPTZ`, `decision_note TEXT`, `created_at`, `updated_at`.
- Seeded with the 9 GO conditions from `docs/PRODUCTION_READINESS.md`, all `open`. The verdict is GO only when every condition is `met` or `waived`; a waiver needs a decision note. No new permissions (Platform Admin only).

**prospects** (049)

- `id UUID PK`, `company_name TEXT NOT NULL`, `contact_name TEXT`, `contact_email TEXT`, `contact_role TEXT` (owner, operations_manager, dispatcher, other), `fleet_size INT` (NULL allowed), `fleet_size_source TEXT NOT NULL DEFAULT 'unknown'` (stated, estimated, unknown), `stage TEXT NOT NULL DEFAULT 'identified'` (identified, contacted, demoed, pilot_offered, pilot_signed, onboarded, declined, lost), `stage_changed_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `source TEXT`, `notes TEXT`, `created_by UUID FK`, `created_at`, `updated_at`.
- No prospects are seeded; a row exists only because an admin recorded a real carrier. No new permissions (Platform Admin only).

**prospect_interactions** (049)

- `id UUID PK`, `prospect_id UUID NOT NULL FK → prospects.id` (CASCADE), `kind TEXT NOT NULL` (email, call, demo, meeting, note), `summary TEXT NOT NULL`, `outcome TEXT`, `recorded_by UUID FK`, `recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `created_at`.

**pilot_measurements** (050)

- `id UUID PK`, `organization_id UUID NOT NULL FK`, `metric_key TEXT NOT NULL` (loads_per_month, invoice_cycle_days, dso_days, invoice_rejection_rate_pct, supervision_minutes_per_load, loads_invoiced_same_day_pct, time_saved_minutes_per_load, processing_accuracy_pct), `value NUMERIC NOT NULL`, `unit TEXT NOT NULL`, `kind TEXT NOT NULL` (baseline, actual), `source TEXT NOT NULL` (customer_statement, measured), `recorded_by UUID FK`, `recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `created_at`.
- No rows are seeded; a measurement exists only because it was recorded from a real pilot. No new permissions (Platform Admin only).

**pricing_decisions** (051)

- `id UUID PK`, `plan_key TEXT NOT NULL`, `old_monthly_price_cents INT`, `new_monthly_price_cents INT`, `evidence TEXT NOT NULL`, `decided_by UUID FK`, `decided_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `created_at`.
- A decision record does not itself change a plan price; the price changes only through the existing `PATCH /v1/admin/pricing-plans/:key`. No new permissions (Platform Admin only).

## 5. Migration plan (Phase 1 — implemented 2026-12-04)

Migrations are numbered and applied in order. All 10 applied on PostgreSQL 16.15 on 2026-12-04; full down/up round-trip verified on the test database.

1. `001` platform: organizations, users, roles, permissions, role_permissions, audit_logs.
2. `002` fleet and parties: fleets, trucks, trailers, drivers, brokers, customers.
3. `003` loads: loads, load_stops, rate_confirmations.
4. `004` documents: documents, document_extractions.
5. `005` billing: invoices, invoice_line_items, payments.
6. `006` integrations: integrations, integration_credentials.
7. `007` agents and workflows: agents, agent_versions, agent_executions, workflows, workflow_executions.
8. `008` approvals, exceptions, notifications.
9. `009` subscriptions, usage_records.
10. `010` indexes and constraints review: add any missing index found by query analysis in Phase 1 testing.

Seed data in migrations is limited to roles, permissions, agents, and workflows. No demo loads, brokers, or invoices are seeded into any environment that could be mistaken for production data. Test fixtures live in `tests/fixtures/` and are clearly marked as test data.

## 6. Migration plan (Phase 2 — in progress)

11. `011` contact requests: `contact_requests` (v0.3.0).
12. `012` Phase 2 permissions: `fleets:view`, `fleets:manage`, `workflows:view`, `workflows:manage`, `approvals:configure` (v0.3.1).
13. `013` per-organization agent configuration: `organization_agents` (v0.3.2).
14. `014` workflow schedules + exception permissions: `workflow_schedules`, `exceptions:view`, `exceptions:manage`, `workflow_executions.error` (v0.3.3).
15. `015` approval policies: `approval_policies` (v0.3.4).
16. `016` notification preferences + `activity:view` permission: `notification_preferences` (v0.3.5).
17. `017` support: `support_tickets`, `support_ticket_messages`, `internal_notes` (v0.3.6).

## 7. Migration plan (Phase 7 — implemented 2026-12-05)

36. `036` payment follow-up: `payment_followups`, `payment_dispute` exception type, `payment_followup` approval subject, `payments:manage` permission (v0.8.0).
37. `037` compliance monitoring: `compliance_documents`, `compliance_tasks`, `compliance_evaluations`, `compliance:manage` permission (v0.8.1).
38. `038` operations intelligence: `operations_reports`, `intelligence:view` + `intelligence:generate` permissions (v0.8.2).
39. `039` operations assistant: `assistant_queries`, `assistant:ask` permission (v0.8.3).
40. `040` agent coordination: `shared_workflow_state`, `agent_handoffs`, `agent_tasks`, `exception_routes`, `workflow_executions.recovered_from_id`, `coordination:view` + `coordination:manage` permissions (v0.8.4).

All 40 migrations applied on PostgreSQL 16.15 on 2026-12-05; 036–040 down/up round-trips verified on the test database. Total permission keys: 56.

## 8. Migration plan (Phase 8 — implemented 2026-12-06)

41. `041` customer onboarding: `onboarding_checklists`, `onboarding_checklist_items`, `user_invitations`, `onboarding:view` + `onboarding:manage` permissions (v0.9.0).
42. `042` service management: `service_configs`, `supervision_assignments`, `sla_events`, `support_tickets.category`, `service:view` + `service:manage` permissions (v0.9.1).
43. `043` subscription billing: `pricing_plans` (seeded hypothesis tiers), `subscriptions` provider columns, `billing_invoices`, `billing_invoice_lines`, `billing_payments`, `billing:view` + `billing:manage` permissions (v0.9.2).
44. `044` usage and costs: `cost_rates` (six metrics seeded NULL), `usage_limits`, `cost_alerts`, `usage:view` + `usage:manage` permissions (v0.9.3).
45. `045` customer support: `kb_articles`, `customer_feedback`, `service_incidents`, `service_incident_updates`; no new permissions (v0.9.4).

## 9. Migration plan (Phase 9 — v0.9.6 implemented 2026-12-07)

46. `046` failed-login lockout: `users.failed_login_attempts`, `users.locked_until`, partial index on `locked_until` (v0.9.6). No new permissions.
47. `047` dead-letter queue: `dead_letter_jobs` (organization, job type/id, payload, error, attempts, status pending/retried/discarded, failed/retried timestamps) + indexes (v0.9.7). No new permissions.

All 47 migrations applied on PostgreSQL 16.15 on 2026-12-07; 046–047 down/up round-trips verified on the test database. Total permission keys: 64.

## 10. Migration plan (Phase 10 — v1.0.0–v1.0.5 implemented 2026-12-07)

48. `048` launch conditions: `launch_conditions` seeded with the 9 GO conditions, all `open` (v1.0.0). No new permissions.
49. `049` prospect database: `prospects`, `prospect_interactions`; no seeded rows (v1.0.1). No new permissions.
50. `050` pilot measurements: `pilot_measurements`; no seeded rows (v1.0.1). No new permissions.
51. `051` pricing decisions: `pricing_decisions`; no seeded rows (v1.0.3). No new permissions.

All 51 migrations applied on PostgreSQL 16.15 on 2026-12-07; 048–051 down/up round-trips verified on the test database. Total permission keys: 64.

# Load-Intake Pipeline (v0.4.4)

The pipeline turns a synced email message into a draft load waiting for
human approval. It is the first end-to-end agent flow in TruckingOps AI:
email → extraction → validation → draft → approval.

## Trigger

- `POST /v1/load-intake/process/:messageId` (permission `loads:create`),
  synchronous, returns the outcome per attachment.
- BullMQ job `load-intake.process` with `{ organization_id,
  email_message_id }`, handled by the queue worker (same service
  function, system actor). Email sync does **not** auto-enqueue it yet;
  a synced rate confirmation waits until the endpoint is called or a job
  is enqueued.

## Flow per attachment

1. Extract text from the stored attachment bytes (real `pdftotext` for
   PDF, real `tesseract` for images, passthrough for text). Unsupported
   types and empty documents stop that attachment honestly
   (`unsupported_attachment` / `extraction_failed`).
2. Deterministic rules-based extraction (`rateConExtractor`) and
   validation (`validateExtraction`). The extraction is stored in
   `document_extractions` either way.
3. **Embedded instructions hard-stop.** If the extraction flags
   `suspicious_content`, the pipeline records the validation exceptions
   plus a high-severity `compliance_flag` exception, audits
   `load_intake.suspicious_document_blocked`, and creates **no draft**.
   Embedded instructions are data, never followed.
4. Validation `invalid` → exceptions recorded, no draft. Duplicate
   document (same SHA-256 already stored) → no draft.
5. **Revision.** If a load with the same load number already exists, a
   new `rate_confirmations` row is inserted (version = max + 1, old rows
   `is_current = false`) plus a `load_change` approval whose payload
   kind is `rate_revision`. The load's own columns are **not** changed.
   Approving that change (Approval Center, MFA) applies the new rate to
   the load; the load status is untouched — its own `load_draft`
   approval still decides approval.
6. **New draft.** A load is created with status `pending_approval`,
   `source_message_id` (provider message id), `source_document_id`,
   `extraction_confidence` (per-field confidence map), pickup/delivery
   stops, and a version-1 `rate_confirmations` row. The broker name is
   matched case-insensitively against existing brokers; no match leaves
   `broker_id` null and the payload says `broker_matched: false`.
   The source document's `load_id` is set. A `workflow_executions` row
   (`awaiting_approval`, idempotent on the message + load) and an
   `agent_executions` row (`awaiting_approval`, thread
   `load-intake-<message_id>`) are written, the outcome is audited
   (`load_intake.draft_created`), and organization Owners are notified.
   A `load_draft` approval is created with the payload below.
7. The message is marked `processed`.

## Idempotency and duplicates

- A message the sync already marked `duplicate` returns
  `duplicate_skipped` and is never processed.
- Re-running the pipeline over a `processed` message returns
  `already_processed` with the existing load and approval ids — no
  second draft, no second approval.
- A revised rate confirmation for an already-recorded document returns
  `already_processed` for that attachment.

## Approval payload

```json
{
  "kind": "load_draft",
  "email_message_id": "...",
  "from_address": "dispatch@broker.example",
  "subject": "Rate Confirmation - Load RC-12345",
  "extracted_fields": { "load_number": "RC-12345", "...": "..." },
  "field_confidence": { "load_number": 1.0, "...": 0.75 },
  "overall_confidence": 0.9,
  "uncertain_fields": ["pieces"],
  "source_document": { "id": "...", "filename": "RC-12345.pdf", "mime_type": "application/pdf", "sha256": "..." },
  "validation": { "outcome": "needs_review", "issues": [] },
  "broker_matched": true,
  "line_haul_derived": false,
  "previous_rate_confirmation_version": null,
  "rate_confirmation_version": 1
}
```

Uncertain fields are confidence below 0.8. `line_haul_derived` is true
only when the broker sent a total but no line haul: the pipeline derives
line haul as total minus the other components and says so, rather than
inventing a component.

## Deciding (Approval Center)

- Approve: the load becomes `approved` (load_draft) or, for a
  `load_change` revision, the new rate lands on the load (status
  untouched).
- Approve with edits: whitelisted load fields only (commodity, weight,
  pieces, equipment, dates, rate components, currency, payment terms,
  broker/customer/driver/truck ids). Rate arithmetic and date order are
  re-checked on the merged values; unknown fields and foreign-tenant
  association ids are rejected. Edits are applied in the same
  transaction as the decision, so a bad edit leaves the approval
  pending.
- Reject: creates an `approval_rejected` exception and moves a linked
  running workflow execution to `exception`. The load stays
  `pending_approval` — a human edits it via `PATCH /v1/loads/:id` or
  cancels it.
- MFA step-up is mandatory to decide (unchanged from Phase 2). The
  `approvals.decision` column now correctly stores the decision
  (`approved` / `edited` / `rejected`); a Phase 2 bug stored the note
  there instead.

## What the pipeline does not do

- It never approves a load. Only a human in the Approval Center does.
- It never silently replaces a rate. Revisions are new versions plus a
  new approval.
- It never connects to a live mailbox. Messages come from the sync
  layer (mock provider in dev/test); the live Gmail/Outlook connection
  is Aqib-only (OAuth consent + Google verification/CASA).
- It never uses an LLM. Extraction is deterministic and rules-based;
  the agent execution records `tokens_in/out: 0` and
  `estimated_cost_cents: 0` honestly.

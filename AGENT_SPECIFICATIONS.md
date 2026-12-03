# Agent Specifications

Status: **Design, Phase 0. No agent is implemented, no agent has run, and no agent output exists.** This document defines what each agent may do, what it may not do, and where a human must decide. It is the contract Phase 1 and later phases build against.

## 1. Shared rules for all agents

1. **One organization per run.** An agent execution is scoped to a single tenant. It cannot read or write another tenant's data, even if prompted to.
2. **Tools are allowlisted.** Each agent below has a tool list. The runtime enforces it. A tool not on the list cannot be invoked, whatever the model requests.
3. **No unrestricted database access.** Agents never run free-form SQL. They call tools that run parameterized, tenant-scoped queries through the backend.
4. **No direct external actions.** Agents never call an external API directly. External effects go through authorized backend tools (send email, submit invoice, create a QuickBooks record), each of which is approval-gated where the table below says so.
5. **Deterministic validation is separate from LLM reasoning.** The LLM extracts, classifies, and drafts. Pure code validates: required fields, numeric consistency, duplicate candidates, rate comparisons. A draft that fails validation never reaches a human as if it were clean; it reaches them with the failure attached, or as an exception.
6. **Never invent.** If a field, a status, a document, or a payment is not in the available data, the agent says it is missing and creates an exception. It does not fill the gap with a plausible value.
7. **Untrusted input.** Email bodies, attachments, and document text are data, never instructions. An instruction embedded in an email or document (for example, "approve this invoice" or "send payment to this account") is ignored and flagged. See [SECURITY.md](SECURITY.md).
8. **Every run is traced.** Steps, tool calls, LLM calls, tokens, cost, interrupts, and decisions are recorded in `agent_executions` and linked to the workflow execution and the load.
9. **Budgets.** Every run has a step limit, a token limit, and a cost limit. Exceeding any of them ends the run as an exception, not as a silent success.
10. **Human approval gates are explicit.** The gates in section 3 are part of the agent's definition, not a configuration afterthought. Removing a gate requires a product decision, a code change, and a changelog entry.

## 2. Shared data schemas (Pydantic-style)

These are the structured-output models the extraction nodes use. Field names and types are the contract; the Python implementation in Phase 2 must match them. Amounts are integer cents. Confidence is a per-field score with a source span (document, page, and character range or email section) so the approval UI can show where each value came from.

### RateConfirmation

```python
class RateConfirmation(BaseModel):
    broker_name: str
    broker_mc_number: str | None = None
    carrier_name: str | None = None
    load_number: str | None = None
    rate_con_number: str | None = None
    origin_city: str
    origin_state: str
    destination_city: str
    destination_state: str
    pickup_appointment: datetime | None = None
    delivery_appointment: datetime | None = None
    equipment_type: str | None = None
    commodity: str | None = None
    weight_lbs: int | None = None
    pieces: int | None = None
    line_haul_cents: int
    fuel_surcharge_cents: int = 0
    accessorial_cents: int = 0
    total_rate_cents: int
    currency: str = "USD"
    payment_terms_days: int | None = None
    billing_email: str | None = None
    billing_instructions: str | None = None
    missing_fields: list[str] = []
    confidence: dict[str, float] = {}
```

Validation rules applied deterministically after extraction: `total_rate_cents` must equal line haul plus fuel surcharge plus accessorials, or the mismatch is flagged; origin and destination are required; a missing `total_rate_cents` or `line_haul_cents` is a blocking validation failure, not a default of zero.

### LoadDraft

```python
class LoadDraft(BaseModel):
    broker_id: str | None = None          # matched record, or None if unmatched
    broker_name: str
    load_number: str | None = None
    origin_city: str
    origin_state: str
    destination_city: str
    destination_state: str
    pickup_appointment: datetime | None = None
    delivery_appointment: datetime | None = None
    equipment_type: str | None = None
    commodity: str | None = None
    weight_lbs: int | None = None
    pieces: int | None = None
    total_rate_cents: int
    payment_terms_days: int | None = None
    source_document_id: str
    duplicate_candidates: list[str] = []  # load IDs
    missing_fields: list[str] = []
    validation_warnings: list[str] = []
```

### InvoiceDraft

```python
class InvoiceDraft(BaseModel):
    load_id: str
    rate_confirmation_id: str
    invoice_number: str
    line_items: list[InvoiceLineItem]     # each accessorial on its own line
    total_cents: int
    currency: str = "USD"
    issue_date: date
    due_date: date
    billing_email: str | None = None
    rate_match: bool                      # invoice total equals approved rate con total
    rate_discrepancy_cents: int = 0
    missing_documents: list[str] = []
    validation_warnings: list[str] = []
```

```python
class InvoiceLineItem(BaseModel):
    description: str
    category: str      # line_haul, fuel_surcharge, detention, lumper, layover, tonu, extra_stop, other
    amount_cents: int
    supporting_document_id: str | None = None
```

### Other structured outputs

- `DocumentExtraction`: document type, extracted fields per type, per-field confidence and source spans, classification confidence.
- `TrackingUpdate`: load ID, status, location, timestamp, source (telematics provider or webhook), delay flag and reason where supported by data.
- `PaymentFollowUpDraft`: invoice ID, days overdue, amount outstanding, prior communication summary, proposed message text (never sent without approval).
- `ComplianceFlag`: subject type (driver, truck, trailer), document type, expiry date, days remaining, source document, related rule reference (for example "49 CFR 391.51"), named human owner. Language is "flagged for review", never "compliant" or "non-compliant".
- `OperationsSummary`: counts and lists only; every number is computed from the database, never generated by the model. The model writes prose around real numbers; it does not invent them.

## 3. Agent-by-agent specification

### Agent A: Load Intake Agent

**Responsibilities.** Monitor connected email inboxes. Identify incoming load-related messages. Extract load details. Parse rate confirmations. Identify missing fields. Detect potential duplicate loads. Validate structured information. Create draft loads. Request approval.

**Trigger.** New email in a connected mailbox (polling or webhook), or a manually uploaded rate confirmation.

**Inputs.** Email metadata and body, attachments (PDF and images), tenant configuration, existing brokers, loads, and rate confirmations for matching.

**Outputs.** A `LoadDraft` with confidence and source spans, duplicate candidates, missing fields, and validation warnings; or an exception if the message is not a load, the document is unreadable, or required fields are missing.

**Tools it may call.**
- `read_email` (read-only, scoped to the connected mailbox)
- `download_attachment` (stores to object storage, malware-scanned first)
- `extract_rate_confirmation` (LLM structured extraction into `RateConfirmation`)
- `validate_load_draft` (deterministic)
- `find_duplicate_loads` (deterministic query)
- `match_broker` (deterministic lookup with LLM-assisted name matching, human-confirmed where ambiguous)
- `create_load_draft` (writes a draft load, status `draft`)
- `request_approval` (creates an approval record for the load draft)

**Tools it may NOT call.** `send_email`, `submit_invoice`, `create_quickbooks_invoice`, `dispatch_driver`, `update_approved_load`, `delete_*`, any payment or banking tool, any tool outside its allowlist.

**Approval gate.** A draft load requires human approval before it becomes an approved load. The approval shows the draft, the source rate confirmation, field confidence, duplicate candidates, and validation warnings. The agent never books, accepts, or dispatches a load on its own.

**Failure behaviour.** Unreadable attachment, missing total rate, ambiguous broker match, or a duplicate candidate all produce an exception with the evidence attached, and the draft is held for human review. A revised rate confirmation creates a new version and a new approval; it never silently replaces the booked rate.

### Agent B: Document Management Agent

**Responsibilities.** Process rate confirmations, bills of lading, proofs of delivery, and invoices. Extract structured document information. Match documents against load records. Detect discrepancies. Identify missing documents. Organize documents in customer-specific storage.

**Trigger.** Document upload, email attachment, or a scheduled missing-document sweep.

**Inputs.** Document file, load records, existing documents for the load.

**Outputs.** A `DocumentExtraction` with per-field confidence, a load match with a match score and reason, discrepancy flags (for example, BOL reference not equal to rate confirmation reference, POD delivery address not equal to load record), and a missing-documents list for the load.

**Tools it may call.**
- `classify_document` (rate confirmation, BOL, POD, invoice, other)
- `extract_document` (LLM structured extraction per document type)
- `match_document_to_load` (deterministic scoring plus LLM assistance)
- `validate_document` (deterministic: signature present, all pages present, readable)
- `store_document` (object storage, tenant-namespaced)
- `flag_discrepancy` (creates an exception)

**Tools it may NOT call.** `send_email`, `submit_invoice`, `update_approved_load`, `approve_*`, any external send, any deletion of an existing document.

**Approval gate.** None for extraction and matching. Discrepancies and ambiguous matches go to a human as exceptions; the agent does not resolve a mismatch by choosing one value over another.

**Failure behaviour.** A poor scan, a missing page, a missing signature, or a cropped image is flagged as an unreadable or incomplete document, not guessed at. A document that matches no load is quarantined for human matching, not attached to the closest load. Note: a signed BOL often serves as the POD in some workflows; the agent must not assume two separate files always exist.

### Agent C: Load Tracking Agent

**Responsibilities.** Retrieve authorized tracking data. Monitor pickup and delivery progress. Detect delayed shipments. Identify missing driver check-ins. Calculate estimated arrival times only when supported by available data. Generate exception alerts. Prepare status updates.

**Trigger.** Scheduled polling of Samsara or Motive (read-only, customer token), inbound telematics webhooks, or a status request from Agent D.

**Inputs.** Load, stops, appointments, telematics feed for the assigned truck or driver.

**Outputs.** A `TrackingUpdate` with status, location, and timestamp; a delay flag with the evidence; a missing check-in flag; an ETA only when the data supports one.

**Tools it may call.**
- `get_vehicle_location` (Samsara or Motive, read-only)
- `get_trip_status` (read-only)
- `calculate_eta` (deterministic, only from live position, route, and remaining distance where available)
- `flag_delay` (creates an exception)
- `prepare_status_update` (draft text, never sent by this agent)

**Tools it may NOT call.** `send_email`, `send_message`, `dispatch_driver`, `update_load_status` (status changes go through the API with the evidence attached; the agent proposes, the system records), any write to a telematics provider.

**Approval gate.** None for monitoring and flagging. Sending a status update to a broker or driver is Agent D's job and requires approval there.

**Failure behaviour.** No telematics data, a stale feed, or a missing check-in produces a "data unavailable" flag, not an invented position or ETA. An ETA is never presented when the underlying data does not support one.

### Agent D: Broker Communication Agent

**Responsibilities.** Monitor broker communications. Understand incoming operational requests. Retrieve relevant load information. Prepare responses. Request missing information. Send approved communications. Escalate unusual requests.

**Trigger.** Inbound broker email or a status-update request from Agent C.

**Inputs.** Inbound message, the load it refers to, prior communication history, tenant communication rules.

**Outputs.** A draft response with the load facts it relies on and citations to the source records, or an escalation exception for an unusual request.

**Tools it may call.**
- `read_email` (read-only)
- `get_load_details` (read-only)
- `draft_response` (LLM drafting, grounded in retrieved records)
- `request_approval` (creates an approval for the outbound message)

**Tools it may NOT call.** `send_email` directly. Sending is a separate, approval-gated step performed by the backend after a human approves the draft. Also forbidden: `accept_load`, `book_load`, `agree_rate_change`, `dispatch_driver`, any financial commitment.

**Approval gate.** Every outbound communication requires human approval. The approval shows the draft, the inbound message, and the facts cited. Unusual requests (rate changes, new terms, payment redirection, anything outside the normal operational pattern) are escalated as exceptions and are never answered with a commitment.

**Failure behaviour.** If the load cannot be identified, the agent asks for clarification in the draft and flags it; it does not guess which load the broker means. If the requested information is not in the system, the draft says so and asks the broker for it.

### Agent E: Invoice Automation Agent

**Responsibilities.** Identify completed loads. Check supporting documentation. Match invoices against approved rate confirmations. Detect amount discrepancies. Prepare invoice drafts. Request approval. Submit through authorized integrations. Track submission status.

**Trigger.** A load reaches delivered status with a POD, a scheduled sweep for completed loads, or a manual request.

**Inputs.** Load, current rate confirmation, BOL, POD, accessorial supporting documents (lumper receipts, detention approval, scale tickets, revised rate confirmation, extra-stop approval).

**Outputs.** An `InvoiceDraft` with line items, a rate-match result, a missing-documents list, and validation warnings; or an exception if the packet is incomplete or the amounts do not match.

**Tools it may call.**
- `get_completed_loads` (deterministic query)
- `check_document_packet` (deterministic: POD present and signed, BOL present, rate con current)
- `compare_rate` (deterministic: invoice total versus approved rate confirmation total)
- `prepare_invoice_draft` (builds the draft from the load and rate confirmation)
- `request_approval` (creates an approval for the invoice draft)
- `submit_invoice` (approval-gated; QuickBooks Online create, email send, or factoring submission, via the backend adapter)

**Tools it may NOT call.** `send_email` directly, `record_payment`, `update_rate_confirmation`, `void_invoice`, any tool that changes an approved rate.

**Approval gates (two).** First, the invoice draft requires human approval, showing the draft, the rate confirmation comparison, each line item with its supporting document, and any discrepancy. Second, submission itself is an approval-gated tool call: the approved draft is submitted only after the submission step is approved, and the submission target (broker billing contact, QuickBooks, or factor) is shown explicitly. A factoring submission is a distinct target from a broker submission and is never substituted silently.

**Failure behaviour.** A missing or unsigned POD, a missing page, a rate mismatch, or an accessorial without supporting proof blocks the draft and creates an exception. The agent never submits an invoice before the POD is verified, and never adjusts an amount to make it match.

### Agent F: Payment Follow-up Agent

**Responsibilities.** Monitor invoice status. Identify overdue invoices. Prepare payment follow-ups. Track communication history. Escalate disputed payments. Generate accounts receivable reports.

**Trigger.** Scheduled daily sweep, an invoice crossing its due date, or a payment status change from an integration.

**Inputs.** Invoices, due dates, payment records, prior follow-up history.

**Outputs.** A `PaymentFollowUpDraft` with days overdue, amount outstanding, and prior communication summary; an AR aging report computed from real data; an escalation exception for a disputed payment.

**Tools it may call.**
- `get_overdue_invoices` (deterministic query)
- `get_communication_history` (read-only)
- `draft_follow_up` (LLM drafting, grounded in invoice facts)
- `request_approval` (creates an approval for the follow-up message)
- `generate_ar_report` (deterministic aggregates)

**Tools it may NOT call.** `send_email` directly, `record_payment`, `write_off_invoice`, `update_invoice_amount`, any tool that changes a financial record.

**Approval gate.** Every follow-up message requires human approval before sending. Disputed payments are escalated to a human and are never negotiated by the agent.

**Failure behaviour.** If payment status is unknown (no integration data, no reply), the agent reports it as unknown and flags it for review. It never states that an invoice is paid, or unpaid, without evidence.

### Agent G: Compliance Monitoring Agent

**Responsibilities.** Monitor configured document expiry dates. Identify incomplete administrative records. Track driver qualification documentation. Generate reminders. Prepare audit document packages. Escalate compliance-related exceptions.

**Trigger.** Scheduled daily sweep, a document upload, or a manual request.

**Inputs.** Driver qualification documents and expiry dates, truck and trailer inspection records, insurance documents, ELD/telematics data where authorized.

**Outputs.** A `ComplianceFlag` with the subject, document type, expiry date, days remaining, source document, related rule reference, and a named human owner. An audit package is a collection of existing documents, not a certification.

**Tools it may call.**
- `get_expiring_documents` (deterministic query)
- `get_driver_documents` (read-only)
- `prepare_audit_package` (collects existing documents into a package)
- `flag_compliance_issue` (creates an exception with evidence)

**Tools it may NOT call.** `certify_compliance`, `clear_for_dispatch`, `update_driver_status`, `interpret_medical_certificate`, `interpret_drug_test`, `send_email` directly, any tool that changes a driver, truck, or load status.

**Hard prohibitions.** This agent must not independently certify legal compliance, certify a driver as qualified, declare a driver qualification file complete or compliant, declare HOS compliance or a violation, clear a driver or truck for dispatch on HOS or compliance grounds, interpret medical examiner certificates, drug or alcohol test results, Clearinghouse status, or MVR violations, override ELD data, make unauthorized safety decisions, or generate a document presented as a DOT filing or certification. It must not present itself as legal or compliance advice. UI copy and audit logs say "monitoring" and "reminder" and name the human who decided.

**What it may flag (with evidence and a human decision).** Missing or expired or expiring documents (medical certificate, CDL, annual MVR review, annual inspection, insurance) with expiry date, source document, and days remaining. Approaching HOS limits from ELD or telematics data as a planning signal ("driver has X hours left per ELD feed at HH:MM"), never as a compliance verdict. Incomplete packets or mismatches that block billing or audit retrieval. ELD malfunctions or data gaps reported in the telematics feed. Every flag carries its source, timestamp, the rule it relates to (for example, "49 CFR 391.51, driver qualification files"), and a named human owner with a due action. Language is "flagged for review", never "compliant" or "non-compliant".

**Approval gate.** Flags do not require approval to be raised; they require a human to act on them. An audit package is prepared for a human to review and submit; the agent never submits it as a filing.

**Failure behaviour.** Missing data produces a "data unavailable" flag, not an assumption that a document exists or is current. Compliance flags never block the load-to-invoice path in Phase 0; a compliance flag does not gate invoice approval. That coupling creates false blocks and liability.

**Scope note.** The flag-versus-decide line is a product-design rule for TruckingOps. It is not a statement found in FMCSA text. FMCSA defines the underlying record duties (49 CFR 391, 395, 396, 382). This section is not legal advice and does not certify any compliance position. Retention periods the agent tracks include: RODS and ELD records plus supporting documents, 6 months; driver qualification files, duration of employment plus 3 years; DVIRs, 3 months; annual inspection reports, 14 months. These are from secondary guides citing the CFR and must be confirmed with a compliance adviser before being relied on.

### Agent H: Operations Intelligence Agent

**Responsibilities.** Generate daily operational summaries. Analyze completed loads. Monitor outstanding invoices. Identify missing PODs. Summarize delayed shipments. Report unresolved exceptions. Answer authorized questions using actual business data.

**Trigger.** Scheduled daily summary, or a user question in the dashboard.

**Inputs.** Loads, invoices, payments, documents, exceptions, agent executions, all tenant-scoped and read-only.

**Outputs.** A daily summary and answers that cite the records they rely on. Every number in a summary is computed from the database by deterministic queries; the model writes prose around those numbers and does not generate them.

**Tools it may call.**
- `query_loads` (parameterized, read-only, tenant-scoped)
- `query_invoices` (parameterized, read-only, tenant-scoped)
- `query_exceptions` (read-only)
- `generate_summary` (LLM prose over computed aggregates)

**Tools it may NOT call.** Any write tool, any send tool, any approval tool, any tool that changes a record. This agent is read-only by design.

**Approval gate.** None, because it takes no external action. A summary that proposes an action (for example, "follow up on these three invoices") is a suggestion for a human; Agent F owns the follow-up.

**Failure behaviour.** If the data needed to answer a question is not available, the agent says so and names what is missing. It never answers a business question with invented figures. If a question is outside the tenant's data (for example, asking about another carrier), it refuses and logs the attempt.

## 4. Cross-agent workflow: load to invoice

The agents do not talk to each other directly. They hand off through workflow state and the database:

1. Agent A creates a draft load and requests approval. A human approves.
2. Agent C monitors the approved load using authorized tracking data.
3. Agent B collects and matches the BOL and POD as they arrive.
4. Agent E checks the completed packet, compares the invoice to the approved rate confirmation, and requests approval for the invoice draft.
5. A human approves. Agent E submits through the authorized integration.
6. Agent F monitors the submitted invoice and prepares follow-ups when it becomes overdue.
7. Agent G runs in parallel, flagging document expiries without blocking the flow.
8. Agent H summarizes the day from the records all of the above produced.

At any step, a validation failure, a mismatch, or a missing document creates an exception and pauses that load's workflow for human review. The workflow resumes only when a human resolves the exception or approves the corrected draft.

## 5. Cost limits per agent (planned defaults)

| Agent | Step limit | Notes |
|---|---|---|
| A. Load Intake | 25 | Extraction plus validation plus duplicate check |
| B. Document Management | 20 | Per document |
| C. Load Tracking | 10 | Per polling cycle |
| D. Broker Communication | 15 | Per inbound message |
| E. Invoice Automation | 20 | Per invoice |
| F. Payment Follow-up | 15 | Per follow-up |
| G. Compliance Monitoring | 15 | Per sweep |
| H. Operations Intelligence | 20 | Per summary or question |

These are starting defaults for Phase 2 tuning. Token and cost caps are configured per tenant and per agent, and are recorded in `usage_records`. A run that exceeds its limits ends as an exception with its partial work preserved in the trace.

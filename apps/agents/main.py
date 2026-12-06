"""TruckingOps AI agent service.

Phase 3: the first real agent graph ships — Load Intake (classify ->
extract -> validate -> draft). The graph is deterministic: extraction is
rules-based and no LLM call is made (no API key is configured). Every
draft ends in `awaiting_approval`; the graph never approves a load.
"""

from __future__ import annotations

import os
import uuid
from typing import Any

import structlog
from fastapi import FastAPI
from pydantic import BaseModel, Field

from broker_comms.graph import AGENT_KEY as BROKER_AGENT_KEY
from broker_comms.graph import GRAPH_VERSION as BROKER_GRAPH_VERSION
from broker_comms.graph import run_broker_comms
from compliance_agent.graph import AGENT_KEY as COMPLIANCE_AGENT_KEY
from compliance_agent.graph import GRAPH_VERSION as COMPLIANCE_GRAPH_VERSION
from compliance_agent.graph import run_compliance
from dispatch_agent.graph import AGENT_KEY as DISPATCH_AGENT_KEY
from dispatch_agent.graph import GRAPH_VERSION as DISPATCH_GRAPH_VERSION
from dispatch_agent.graph import run_dispatch_agent
from document_agent.graph import (
    AGENT_KEY as DOCUMENT_AGENT_KEY,
)
from document_agent.graph import GRAPH_VERSION as DOCUMENT_GRAPH_VERSION
from document_agent.graph import run_document_agent
from invoice_agent.graph import AGENT_KEY as INVOICE_AGENT_KEY
from invoice_agent.graph import GRAPH_VERSION as INVOICE_GRAPH_VERSION
from invoice_agent.graph import run_invoice_agent
from load_intake.graph import AGENT_KEY, GRAPH_VERSION, run_load_intake
from load_tracking.graph import AGENT_KEY as TRACKING_AGENT_KEY
from load_tracking.graph import GRAPH_VERSION as TRACKING_GRAPH_VERSION
from load_tracking.graph import run_load_tracking
from ops_assistant.graph import AGENT_KEY as ASSISTANT_AGENT_KEY
from ops_assistant.graph import GRAPH_VERSION as ASSISTANT_GRAPH_VERSION
from ops_assistant.graph import run_ops_assistant
from ops_intelligence.graph import AGENT_KEY as OPS_AGENT_KEY
from ops_intelligence.graph import GRAPH_VERSION as OPS_GRAPH_VERSION
from ops_intelligence.graph import run_ops_intelligence
from payment_followup.graph import AGENT_KEY as PAYMENT_AGENT_KEY
from payment_followup.graph import GRAPH_VERSION as PAYMENT_GRAPH_VERSION
from payment_followup.graph import run_payment_followup

logger = structlog.get_logger("truckingops-agents")

app = FastAPI(title="TruckingOps AI Agent Service", version="0.7.3")

AGENT_CATALOG = [
    {
        "key": AGENT_KEY,
        "name": "Load Intake",
        "version": GRAPH_VERSION,
        "description": (
            "Reads broker email, extracts rate confirmations, drafts loads for human approval."
        ),
        "graph_nodes": ["classify", "extract", "validate", "draft"],
        "llm": "unconfigured (rules-based extraction)",
    },
    {
        "key": DOCUMENT_AGENT_KEY,
        "name": "Document Agent",
        "version": DOCUMENT_GRAPH_VERSION,
        "description": (
            "Classifies trucking documents, extracts their fields with "
            "rules, and validates them for human review."
        ),
        "graph_nodes": ["classify", "extract", "validate", "review"],
        "llm": "unconfigured (rules-based extraction)",
    },
    {
        "key": INVOICE_AGENT_KEY,
        "name": "Invoice Automation",
        "version": INVOICE_GRAPH_VERSION,
        "description": (
            "Builds invoice drafts from rate confirmations, verifies them "
            "against the approved rate, checks the supporting packet, and "
            "queues them for human approval. Never approves or submits."
        ),
        "graph_nodes": ["build_draft", "verify_rate", "check_readiness", "review"],
        "llm": "unconfigured (deterministic rules)",
    },
    {
        "key": TRACKING_AGENT_KEY,
        "name": "Load Tracking",
        "version": TRACKING_GRAPH_VERSION,
        "description": (
            "Monitors the linked provider vehicle for a load, detects "
            "missing location updates, stale ETAs and delays from "
            "available data only, and raises alerts for human review. "
            "Never changes a load status, dispatches, or messages anyone."
        ),
        "graph_nodes": ["monitor", "detect", "alert", "review"],
        "llm": "unconfigured (deterministic rules)",
    },
    {
        "key": DISPATCH_AGENT_KEY,
        "name": "Dispatch Coordination",
        "version": DISPATCH_GRAPH_VERSION,
        "description": (
            "Ranks available driver/truck/trailer combinations for an "
            "approved load by availability, equipment compatibility and "
            "schedule conflicts, and prepares dispatch instructions. "
            "Never dispatches: a human approval is the only path."
        ),
        "graph_nodes": ["gather", "check_conflicts", "recommend", "review"],
        "llm": "unconfigured (deterministic rules)",
    },
    {
        "key": BROKER_AGENT_KEY,
        "name": "Broker Communication",
        "version": BROKER_GRAPH_VERSION,
        "description": (
            "Classifies inbound broker email, retrieves load context, "
            "and prepares status, pickup, delivery and missing-"
            "information drafts for human approval. Unusual requests "
            "are escalated, never answered with a commitment."
        ),
        "graph_nodes": ["classify", "context", "draft", "review"],
        "llm": "unconfigured (deterministic rules)",
    },
    {
        "key": PAYMENT_AGENT_KEY,
        "name": "Payment Follow-up",
        "version": PAYMENT_GRAPH_VERSION,
        "description": (
            "Ages open invoices from real due dates and received payments, "
            "identifies overdue invoices, and prepares payment-reminder "
            "drafts for human approval. Never sends a message, changes an "
            "invoice status, or escalates a dispute."
        ),
        "graph_nodes": ["gather", "identify", "draft", "review"],
        "llm": "unconfigured (deterministic rules)",
    },
    {
        "key": COMPLIANCE_AGENT_KEY,
        "name": "Compliance Monitoring",
        "version": COMPLIANCE_GRAPH_VERSION,
        "description": (
            "Tracks driver and vehicle documents, flags expired, "
            "expiring-soon, and missing documents, and prepares "
            "compliance tasks for a human owner. Flags only — it never "
            "certifies compliance or clears a driver for dispatch."
        ),
        "graph_nodes": ["gather", "evaluate", "task", "review"],
        "llm": "unconfigured (deterministic rules)",
    },
    {
        "key": OPS_AGENT_KEY,
        "name": "Operations Intelligence",
        "version": OPS_GRAPH_VERSION,
        "description": (
            "Computes daily operational summaries, revenue, truck "
            "utilization, delayed loads, missing PODs, and exception "
            "summaries from the tenant's own database rows. Every number "
            "is a deterministic computation — nothing is model-generated "
            "or estimated."
        ),
        "graph_nodes": ["gather", "compute", "review"],
        "llm": "unconfigured (deterministic rules)",
    },
    {
        "key": ASSISTANT_AGENT_KEY,
        "name": "Operations Assistant",
        "version": ASSISTANT_GRAPH_VERSION,
        "description": (
            "Answers natural-language operations questions from the "
            "tenant's own data with a deterministic intent catalog — "
            "no model call, no API key. Every answer cites its source "
            "rows; unsupported questions are refused, never guessed."
        ),
        "graph_nodes": ["parse", "answer", "review"],
        "llm": "unconfigured (deterministic rules)",
    },
]


@app.get("/health")
async def health() -> dict[str, Any]:
    """Liveness check. Lists the agents whose graphs are implemented."""
    return {
        "status": "ok",
        "service": "agents",
        "version": "0.6.3",
        "agents": [a["key"] for a in AGENT_CATALOG],
        "llm_configured": bool(os.environ.get("LLM_API_KEY")),
    }


class OpsIntelligenceRunRequest(BaseModel):
    """One operations-intelligence run. Structured rows only: the caller
    (API) has already assembled the loads, documents, invoices,
    payments, exceptions, and trucks; the agent service never fetches
    records itself in this version."""

    loads: list[dict[str, Any]] | None = Field(default=None)
    documents: list[dict[str, Any]] | None = Field(default=None)
    invoices: list[dict[str, Any]] | None = Field(default=None)
    payments: list[dict[str, Any]] | None = Field(default=None)
    exceptions: list[dict[str, Any]] | None = Field(default=None)
    trucks: list[dict[str, Any]] | None = Field(default=None)
    as_of: str | None = Field(default=None, max_length=10)
    thread_id: str | None = Field(default=None, max_length=200)


@app.post("/agents/ops-intelligence/run")
async def run_ops_intelligence_endpoint(body: OpsIntelligenceRunRequest) -> dict[str, Any]:
    """Run the operations intelligence agent graph once and return the final state."""
    thread_id = body.thread_id or f"ops-intelligence-{uuid.uuid4()}"
    result = run_ops_intelligence(
        loads=body.loads,
        documents=body.documents,
        invoices=body.invoices,
        payments=body.payments,
        exceptions=body.exceptions,
        trucks=body.trucks,
        as_of=body.as_of,
        thread_id=thread_id,
    )
    logger.info(
        "ops-intelligence run finished",
        thread_id=thread_id,
        status=result.get("status"),
    )
    return {
        "agent": OPS_AGENT_KEY,
        "version": OPS_GRAPH_VERSION,
        "thread_id": thread_id,
        "summary": result.get("summary"),
        "status": result.get("status"),
        "error": result.get("error"),
    }


@app.get("/agents")
async def list_agents() -> dict[str, Any]:
    """Agent catalog: only agents with an implemented graph."""
    return {"data": AGENT_CATALOG}


class LoadIntakeRunRequest(BaseModel):
    """One load-intake run. Text only: the caller (API pipeline) has
    already extracted document text; the agent service never fetches mail
    or files itself in this version."""

    email_subject: str = Field(min_length=1, max_length=500)
    email_body: str = Field(min_length=1, max_length=100_000)
    attachment_text: str | None = Field(default=None, max_length=500_000)
    thread_id: str | None = Field(default=None, max_length=200)


@app.post("/agents/load-intake/run")
async def run_load_intake_endpoint(body: LoadIntakeRunRequest) -> dict[str, Any]:
    """Run the load-intake graph once and return the final state."""
    thread_id = body.thread_id or f"load-intake-{uuid.uuid4()}"
    result = run_load_intake(
        email_subject=body.email_subject,
        email_body=body.email_body,
        attachment_text=body.attachment_text,
        thread_id=thread_id,
    )
    logger.info(
        "load-intake run finished",
        thread_id=thread_id,
        classification=result.get("classification"),
        status=result.get("status"),
    )
    return {
        "agent": AGENT_KEY,
        "version": GRAPH_VERSION,
        "thread_id": thread_id,
        "classification": result.get("classification"),
        "classification_confidence": result.get("classification_confidence"),
        "extraction": result.get("extraction"),
        "validation_issues": result.get("validation_issues", []),
        "draft": result.get("draft"),
        "status": result.get("status"),
        "error": result.get("error"),
    }


class DocumentRunRequest(BaseModel):
    """One document-agent run. Text only: the caller (API pipeline) has
    already extracted document text; the agent service never fetches
    files itself in this version."""

    document_text: str = Field(min_length=1, max_length=500_000)
    thread_id: str | None = Field(default=None, max_length=200)


@app.post("/agents/document/run")
async def run_document_endpoint(body: DocumentRunRequest) -> dict[str, Any]:
    """Run the document agent graph once and return the final state."""
    thread_id = body.thread_id or f"document-{uuid.uuid4()}"
    result = run_document_agent(
        document_text=body.document_text,
        thread_id=thread_id,
    )
    logger.info(
        "document run finished",
        thread_id=thread_id,
        classification=result.get("classification"),
        status=result.get("status"),
    )
    return {
        "agent": DOCUMENT_AGENT_KEY,
        "version": DOCUMENT_GRAPH_VERSION,
        "thread_id": thread_id,
        "classification": result.get("classification"),
        "classification_confidence": result.get("classification_confidence"),
        "secondary_types": result.get("secondary_types", []),
        "extraction": result.get("extraction"),
        "validation_issues": result.get("validation_issues", []),
        "validation_outcome": result.get("validation_outcome"),
        "status": result.get("status"),
        "error": result.get("error"),
    }


class InvoiceRunRequest(BaseModel):
    """One invoice-agent run. Structured data only: the caller (API) has
    already assembled the load, rate confirmation, line items and the
    documents matched to the load; the agent service never fetches
    records itself in this version."""

    load_number: str = Field(min_length=1, max_length=100)
    rate_con: dict[str, Any]
    line_items: list[dict[str, Any]] | None = Field(default=None)
    matched_documents: list[dict[str, Any]] | None = Field(default=None)
    billing_target: str | None = Field(default=None, max_length=500)
    thread_id: str | None = Field(default=None, max_length=200)


@app.post("/agents/invoice/run")
async def run_invoice_endpoint(body: InvoiceRunRequest) -> dict[str, Any]:
    """Run the invoice agent graph once and return the final state."""
    thread_id = body.thread_id or f"invoice-{uuid.uuid4()}"
    result = run_invoice_agent(
        load_number=body.load_number,
        rate_con=body.rate_con,
        line_items=body.line_items,
        matched_documents=body.matched_documents,
        billing_target=body.billing_target,
        thread_id=thread_id,
    )
    logger.info(
        "invoice run finished",
        thread_id=thread_id,
        status=result.get("status"),
    )
    return {
        "agent": INVOICE_AGENT_KEY,
        "version": INVOICE_GRAPH_VERSION,
        "thread_id": thread_id,
        "draft": result.get("draft"),
        "rate_comparison": result.get("rate_comparison"),
        "rate_discrepancies": result.get("rate_discrepancies", []),
        "readiness": result.get("readiness"),
        "readiness_gaps": result.get("readiness_gaps", []),
        "status": result.get("status"),
        "error": result.get("error"),
    }


class LoadTrackingRunRequest(BaseModel):
    """One load-tracking run. Structured data only: the caller (API) has
    already assembled the load status, linked vehicle, latest position
    timestamp and ETA; the agent service never fetches provider data
    itself in this version."""

    load_number: str = Field(min_length=1, max_length=100)
    load_status: str = Field(min_length=1, max_length=50)
    vehicle_external_id: str | None = Field(default=None, max_length=200)
    last_position_at: str | None = Field(default=None)
    eta_at: str | None = Field(default=None)
    eta_source: str = Field(default="none", max_length=20)
    thread_id: str | None = Field(default=None, max_length=200)


@app.post("/agents/load-tracking/run")
async def run_load_tracking_endpoint(body: LoadTrackingRunRequest) -> dict[str, Any]:
    """Run the load-tracking agent graph once and return the final state."""
    thread_id = body.thread_id or f"load-tracking-{uuid.uuid4()}"
    result = run_load_tracking(
        load_number=body.load_number,
        load_status=body.load_status,
        vehicle_external_id=body.vehicle_external_id,
        last_position_at=body.last_position_at,
        eta_at=body.eta_at,
        eta_source=body.eta_source,
        thread_id=thread_id,
    )
    logger.info(
        "load-tracking run finished",
        thread_id=thread_id,
        status=result.get("status"),
        alerts=len(result.get("alerts") or []),
    )
    return {
        "agent": TRACKING_AGENT_KEY,
        "version": TRACKING_GRAPH_VERSION,
        "thread_id": thread_id,
        "alerts": result.get("alerts", []),
        "eta_usable": result.get("eta_usable"),
        "minutes_since_last_position": result.get("minutes_since_last_position"),
        "status": result.get("status"),
        "error": result.get("error"),
    }


class DispatchRunRequest(BaseModel):
    """One dispatch-agent run. Structured data only: the caller (API) has
    already assembled the load, drivers, trucks, trailers and live loads;
    the agent service never fetches records itself in this version."""

    load: dict[str, Any]
    drivers: list[dict[str, Any]] | None = Field(default=None)
    trucks: list[dict[str, Any]] | None = Field(default=None)
    trailers: list[dict[str, Any]] | None = Field(default=None)
    live_loads: list[dict[str, Any]] | None = Field(default=None)
    thread_id: str | None = Field(default=None, max_length=200)


@app.post("/agents/dispatch/run")
async def run_dispatch_endpoint(body: DispatchRunRequest) -> dict[str, Any]:
    """Run the dispatch agent graph once and return the final state."""
    thread_id = body.thread_id or f"dispatch-{uuid.uuid4()}"
    result = run_dispatch_agent(
        load=body.load,
        drivers=body.drivers,
        trucks=body.trucks,
        trailers=body.trailers,
        live_loads=body.live_loads,
        thread_id=thread_id,
    )
    logger.info(
        "dispatch run finished",
        thread_id=thread_id,
        status=result.get("status"),
        recommendations=len((result.get("result") or {}).get("recommendations") or []),
    )
    return {
        "agent": DISPATCH_AGENT_KEY,
        "version": DISPATCH_GRAPH_VERSION,
        "thread_id": thread_id,
        "result": result.get("result"),
        "instructions": result.get("instructions"),
        "status": result.get("status"),
        "error": result.get("error"),
    }


class BrokerCommsRunRequest(BaseModel):
    """One broker-communication run. Structured data only: the caller
    (API) has already assembled the email text, the draft kind and the
    load context; the agent service never fetches mail or records
    itself in this version."""

    email_subject: str = Field(min_length=1, max_length=500)
    email_body: str = Field(min_length=1, max_length=100_000)
    kind: str = Field(default="status_update", max_length=50)
    load_context: dict[str, Any] | None = Field(default=None)
    thread_id: str | None = Field(default=None, max_length=200)


@app.post("/agents/broker-comms/run")
async def run_broker_comms_endpoint(body: BrokerCommsRunRequest) -> dict[str, Any]:
    """Run the broker communication agent graph once and return the final state."""
    thread_id = body.thread_id or f"broker-comms-{uuid.uuid4()}"
    result = run_broker_comms(
        email_subject=body.email_subject,
        email_body=body.email_body,
        kind=body.kind,
        load_context=body.load_context,
        thread_id=thread_id,
    )
    logger.info(
        "broker-comms run finished",
        thread_id=thread_id,
        status=result.get("status"),
        classification=(result.get("classification") or {}).get("classification"),
    )
    return {
        "agent": BROKER_AGENT_KEY,
        "version": BROKER_GRAPH_VERSION,
        "thread_id": thread_id,
        "classification": result.get("classification"),
        "unusual_reason": result.get("unusual_reason"),
        "draft_subject": result.get("draft_subject"),
        "draft_body": result.get("draft_body"),
        "status": result.get("status"),
        "error": result.get("error"),
    }


class PaymentFollowupRunRequest(BaseModel):
    """One payment follow-up run. Structured invoice rows only: the
    caller (API) has already assembled the invoices, balances and
    billing emails; the agent service never fetches records itself in
    this version."""

    invoices: list[dict[str, Any]] | None = Field(default=None)
    as_of: str | None = Field(default=None, max_length=10)
    thread_id: str | None = Field(default=None, max_length=200)


@app.post("/agents/payment-followup/run")
async def run_payment_followup_endpoint(body: PaymentFollowupRunRequest) -> dict[str, Any]:
    """Run the payment follow-up agent graph once and return the final state."""
    thread_id = body.thread_id or f"payment-followup-{uuid.uuid4()}"
    result = run_payment_followup(
        invoices=body.invoices,
        as_of=body.as_of,
        thread_id=thread_id,
    )
    logger.info(
        "payment-followup run finished",
        thread_id=thread_id,
        status=result.get("status"),
        drafts=len(result.get("drafts") or []),
    )
    return {
        "agent": PAYMENT_AGENT_KEY,
        "version": PAYMENT_GRAPH_VERSION,
        "thread_id": thread_id,
        "aged": result.get("aged"),
        "overdue": result.get("overdue"),
        "drafts": result.get("drafts"),
        "blocked_reasons": result.get("blocked_reasons"),
        "status": result.get("status"),
        "error": result.get("error"),
    }


class ComplianceRunRequest(BaseModel):
    """One compliance run. Structured subject rows only: the caller
    (API) has already assembled the drivers, trucks, trailers and
    recorded documents; the agent service never fetches records itself
    in this version."""

    drivers: list[dict[str, Any]] | None = Field(default=None)
    trucks: list[dict[str, Any]] | None = Field(default=None)
    trailers: list[dict[str, Any]] | None = Field(default=None)
    documents: list[dict[str, Any]] | None = Field(default=None)
    as_of: str | None = Field(default=None, max_length=10)
    thread_id: str | None = Field(default=None, max_length=200)


@app.post("/agents/compliance/run")
async def run_compliance_endpoint(body: ComplianceRunRequest) -> dict[str, Any]:
    """Run the compliance monitoring agent graph once and return the final state."""
    thread_id = body.thread_id or f"compliance-{uuid.uuid4()}"
    result = run_compliance(
        drivers=body.drivers,
        trucks=body.trucks,
        trailers=body.trailers,
        documents=body.documents,
        as_of=body.as_of,
        thread_id=thread_id,
    )
    logger.info(
        "compliance run finished",
        thread_id=thread_id,
        status=result.get("status"),
        flags=len(result.get("flags") or []),
    )
    return {
        "agent": COMPLIANCE_AGENT_KEY,
        "version": COMPLIANCE_GRAPH_VERSION,
        "thread_id": thread_id,
        "flags": result.get("flags"),
        "tasks": result.get("tasks"),
        "status": result.get("status"),
        "error": result.get("error"),
    }


class OpsAssistantRunRequest(BaseModel):
    """One assistant run. Structured rows only: the caller (API) has
    already assembled the loads, documents, invoices, payments,
    exceptions, trucks, and drivers; the agent service never fetches
    records itself in this version."""

    question: str = Field(default="", max_length=1000)
    permissions: list[str] | None = Field(default=None)
    loads: list[dict[str, Any]] | None = Field(default=None)
    documents: list[dict[str, Any]] | None = Field(default=None)
    invoices: list[dict[str, Any]] | None = Field(default=None)
    payments: list[dict[str, Any]] | None = Field(default=None)
    exceptions: list[dict[str, Any]] | None = Field(default=None)
    trucks: list[dict[str, Any]] | None = Field(default=None)
    drivers: list[dict[str, Any]] | None = Field(default=None)
    as_of: str | None = Field(default=None, max_length=10)
    thread_id: str | None = Field(default=None, max_length=200)


@app.post("/agents/ops-assistant/run")
async def run_ops_assistant_endpoint(body: OpsAssistantRunRequest) -> dict[str, Any]:
    """Run the operations assistant agent graph once and return the final state."""
    thread_id = body.thread_id or f"ops-assistant-{uuid.uuid4()}"
    result = run_ops_assistant(
        question=body.question,
        permissions=body.permissions,
        loads=body.loads,
        documents=body.documents,
        invoices=body.invoices,
        payments=body.payments,
        exceptions=body.exceptions,
        trucks=body.trucks,
        drivers=body.drivers,
        as_of=body.as_of,
        thread_id=thread_id,
    )
    logger.info(
        "ops-assistant run finished",
        thread_id=thread_id,
        status=result.get("status"),
        intent=result.get("intent"),
    )
    return {
        "agent": ASSISTANT_AGENT_KEY,
        "version": ASSISTANT_GRAPH_VERSION,
        "thread_id": thread_id,
        "intent": result.get("intent"),
        "answer": result.get("answer"),
        "citations": result.get("citations"),
        "status": result.get("status"),
        "error": result.get("error"),
    }

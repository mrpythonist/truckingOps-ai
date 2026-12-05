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

from document_agent.graph import (
    AGENT_KEY as DOCUMENT_AGENT_KEY,
)
from document_agent.graph import GRAPH_VERSION as DOCUMENT_GRAPH_VERSION
from document_agent.graph import run_document_agent
from invoice_agent.graph import AGENT_KEY as INVOICE_AGENT_KEY
from invoice_agent.graph import GRAPH_VERSION as INVOICE_GRAPH_VERSION
from invoice_agent.graph import run_invoice_agent
from load_intake.graph import AGENT_KEY, GRAPH_VERSION, run_load_intake

logger = structlog.get_logger("truckingops-agents")

app = FastAPI(title="TruckingOps AI Agent Service", version="0.6.3")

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

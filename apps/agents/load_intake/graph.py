"""Load Intake agent graph (v0.4.1).

First real agent graph in the service: classify -> extract -> validate ->
draft. The graph is deterministic in tests: extraction is the rules-based
extractor (no LLM call — no API key is configured), validation is the
same field-level rules the API applies, and the graph NEVER approves a
load on its own: every draft ends in `awaiting_approval` for a human.
"""

from __future__ import annotations

import re
from typing import Any, TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph

from .extractor import extract_rate_confirmation

GRAPH_VERSION = "0.4.1"
AGENT_KEY = "load_intake"

LOAD_KEYWORDS = [
    "load number",
    "pickup",
    "delivery",
    "dispatch",
    "broker",
    "rate",
    "truck",
    "trailer",
    "detention",
    "lumper",
]

REQUIRED_FIELDS = [
    "broker_name",
    "load_number",
    "pickup_city",
    "pickup_state",
    "pickup_date",
    "delivery_city",
    "delivery_state",
    "delivery_date",
    "total_rate_cents",
]


class LoadIntakeState(TypedDict, total=False):
    """Graph state. Only data, never credentials or live provider objects."""

    email_subject: str
    email_body: str
    attachment_text: str | None
    classification: str
    classification_confidence: float
    extraction: dict[str, Any] | None
    validation_issues: list[dict[str, Any]]
    draft: dict[str, Any] | None
    status: str
    error: str | None


def classify_email(subject: str, body: str) -> tuple[str, float]:
    """Deterministic rules classifier; mirrors the API classifyEmail."""
    text = f"{subject}\n{body}".lower()
    if "rate confirmation" in text or "rate con" in text:
        return "rate_confirmation", 0.95
    if "bill of lading" in text or re.search(r"\bbol\b", text):
        return "bol", 0.9
    if "proof of delivery" in text or re.search(r"\bpod\b", text):
        return "pod", 0.9
    if "invoice" in text:
        return "invoice", 0.85
    hits = sum(1 for keyword in LOAD_KEYWORDS if keyword in text)
    if hits >= 2:
        return "load_related", 0.7
    if hits == 1:
        return "load_related", 0.55
    return "other", 0.8


def classify_node(state: LoadIntakeState) -> LoadIntakeState:
    classification, confidence = classify_email(
        state.get("email_subject", ""), state.get("email_body", "")
    )
    return {**state, "classification": classification, "classification_confidence": confidence}


def extract_node(state: LoadIntakeState) -> LoadIntakeState:
    text = state.get("attachment_text") or state.get("email_body", "")
    if not text or not text.strip():
        return {**state, "status": "failed", "error": "no readable text to extract from"}
    extraction = extract_rate_confirmation(text)
    return {**state, "extraction": extraction}


def validate_node(state: LoadIntakeState) -> LoadIntakeState:
    """Field-level validation that needs no database: required fields,
    date order, and rate arithmetic. Duplicate detection needs the
    database and runs in the API pipeline (v0.4.2), not in this graph."""
    issues: list[dict[str, Any]] = []
    extraction = state.get("extraction")
    if not extraction:
        return {
            **state,
            "validation_issues": [
                {
                    "field": "*",
                    "code": "no_extraction",
                    "message": "No extraction to validate",
                    "severity": "error",
                }
            ],
            "status": "failed",
        }
    fields = extraction["fields"]
    for key in REQUIRED_FIELDS:
        if fields.get(key) is None:
            issues.append(
                {
                    "field": key,
                    "code": "missing_field",
                    "message": f"Required field {key} was not extracted",
                    "severity": "error",
                }
            )
    pickup = fields.get("pickup_date")
    delivery = fields.get("delivery_date")
    if pickup and delivery and delivery < pickup:
        issues.append(
            {
                "field": "delivery_date",
                "code": "inconsistent_dates",
                "message": "Delivery date is before pickup date",
                "severity": "error",
            }
        )
    line_haul = fields.get("line_haul_cents")
    fuel = fields.get("fuel_surcharge_cents") or 0
    accessorial = fields.get("accessorial_cents") or 0
    total = fields.get("total_rate_cents")
    if line_haul is not None and total is not None:
        if line_haul + fuel + accessorial != total:
            issues.append(
                {
                    "field": "total_rate_cents",
                    "code": "rate_mismatch",
                    "message": (
                        f"Line haul ({line_haul}) + fuel ({fuel})"
                        f" + accessorial ({accessorial}) != total ({total})"
                    ),
                    "severity": "error",
                }
            )
    # Low-confidence fields need a human look even when present.
    for key, value in extraction.get("field_confidence", {}).items():
        if value < 0.8 and fields.get(key) is not None:
            issues.append(
                {
                    "field": key,
                    "code": "low_confidence",
                    "message": f"Field {key} extracted with low confidence ({value}); verify it",
                    "severity": "warning",
                }
            )
    if extraction.get("suspicious_content"):
        issues.append(
            {
                "field": "*",
                "code": "suspicious_content",
                "message": (
                    "Document contains embedded instructions: "
                    + ", ".join(extraction["suspicious_matches"])
                ),
                "severity": "error",
            }
        )
    return {**state, "validation_issues": issues}


def draft_node(state: LoadIntakeState) -> LoadIntakeState:
    """Build the draft load payload. The draft is never approved here:
    status is always awaiting_approval for a human decision."""
    extraction = state.get("extraction") or {}
    fields = extraction.get("fields", {})
    issues = state.get("validation_issues", [])
    draft = {
        "load_number": fields.get("load_number"),
        "broker_name": fields.get("broker_name"),
        "rate_con_number": fields.get("rate_con_number"),
        "pickup": {
            "city": fields.get("pickup_city"),
            "state": fields.get("pickup_state"),
            "date": fields.get("pickup_date"),
            "time": fields.get("pickup_time"),
        },
        "delivery": {
            "city": fields.get("delivery_city"),
            "state": fields.get("delivery_state"),
            "date": fields.get("delivery_date"),
            "time": fields.get("delivery_time"),
        },
        "line_haul_cents": fields.get("line_haul_cents"),
        "fuel_surcharge_cents": fields.get("fuel_surcharge_cents"),
        "accessorial_cents": fields.get("accessorial_cents"),
        "total_rate_cents": fields.get("total_rate_cents"),
        "commodity": fields.get("commodity"),
        "weight_lbs": fields.get("weight_lbs"),
        "pieces": fields.get("pieces"),
        "equipment_type": fields.get("equipment_type"),
        "special_instructions": fields.get("special_instructions"),
        "payment_terms_days": fields.get("payment_terms_days"),
        "field_confidence": extraction.get("field_confidence", {}),
        "overall_confidence": extraction.get("overall_confidence", 0),
        "validation_issues": issues,
        "suspicious_content": extraction.get("suspicious_content", False),
    }
    status = "awaiting_approval"
    if issues:
        status = "needs_review"
    return {**state, "draft": draft, "status": status}


def _route_after_classify(state: LoadIntakeState) -> str:
    if state.get("classification") in ("rate_confirmation", "load_related"):
        return "extract"
    return END


def _route_after_extract(state: LoadIntakeState) -> str:
    if state.get("status") == "failed":
        return END
    return "validate"


def build_graph() -> Any:
    graph = StateGraph(LoadIntakeState)
    graph.add_node("classify", classify_node)
    graph.add_node("extract", extract_node)
    graph.add_node("validate", validate_node)
    graph.add_node("draft", draft_node)
    graph.set_entry_point("classify")
    graph.add_conditional_edges("classify", _route_after_classify, {"extract": "extract", END: END})
    graph.add_conditional_edges("extract", _route_after_extract, {"validate": "validate", END: END})
    graph.add_edge("validate", "draft")
    graph.add_edge("draft", END)
    return graph.compile(checkpointer=MemorySaver())


_GRAPH = build_graph()


def run_load_intake(
    *,
    email_subject: str,
    email_body: str,
    attachment_text: str | None = None,
    thread_id: str = "load-intake-test",
) -> LoadIntakeState:
    """Run the load-intake graph once. Returns the final state, including
    the draft (or a skipped/failed status with the reason)."""
    initial: LoadIntakeState = {
        "email_subject": email_subject,
        "email_body": email_body,
        "attachment_text": attachment_text,
        "classification": "unclassified",
        "classification_confidence": 0.0,
        "extraction": None,
        "validation_issues": [],
        "draft": None,
        "status": "skipped",
        "error": None,
    }
    result = _GRAPH.invoke(initial, config={"configurable": {"thread_id": thread_id}})
    return result

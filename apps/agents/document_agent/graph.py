"""Document agent graph (v0.5.2).

classify -> extract -> validate -> review. Deterministic: classification
and extraction are rules-based (no LLM call — no API key is configured).
The graph NEVER approves a document: every run ends in
`awaiting_review` (clean) or `needs_review` (issues found), and
suspicious content ends `rejected`. Types the Python agent cannot
extract (lumper/scale/detention in this version; unknown/other) skip
extraction honestly instead of guessing.
"""

from __future__ import annotations

from typing import Any, TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph

from .classifier import classify_document_text
from .extractors import (
    EXTRACTABLE_TYPES,
    TS_ONLY_TYPES,
    extract_document_fields,
    validate_document_extraction,
)

GRAPH_VERSION = "0.5.2"
AGENT_KEY = "document_agent"


class DocumentAgentState(TypedDict, total=False):
    """Graph state. Only data, never credentials or live provider objects."""

    document_text: str
    classification: str
    classification_confidence: float
    secondary_types: list[str]
    extraction: dict[str, Any] | None
    validation_issues: list[dict[str, Any]]
    validation_outcome: str | None
    status: str
    error: str | None


def classify_node(state: DocumentAgentState) -> DocumentAgentState:
    result = classify_document_text(state.get("document_text", ""))
    return {
        **state,
        "classification": result["type"],
        "classification_confidence": result["confidence"],
        "secondary_types": result.get("secondary_types", []),
    }


def extract_node(state: DocumentAgentState) -> DocumentAgentState:
    text = state.get("document_text", "")
    if not text or not text.strip():
        return {**state, "status": "failed", "error": "no readable text to extract from"}
    doc_type = state.get("classification", "unknown")
    if doc_type in TS_ONLY_TYPES:
        return {
            **state,
            "status": "skipped",
            "error": (
                f"extraction for {doc_type} is TypeScript-only in v0.5.2 (no Python extractor)"
            ),
        }
    extraction = extract_document_fields(doc_type, text)
    return {**state, "extraction": extraction}


def validate_node(state: DocumentAgentState) -> DocumentAgentState:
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
            "validation_outcome": "invalid",
            "status": "failed",
        }
    if extraction.get("suspicious_content"):
        return {
            **state,
            "validation_issues": [
                {
                    "field": "*",
                    "code": "suspicious_content",
                    "message": (
                        "Document contains embedded instructions: "
                        + ", ".join(extraction.get("suspicious_matches", []))
                    ),
                    "severity": "error",
                }
            ],
            "validation_outcome": "invalid",
            "status": "rejected",
        }
    result = validate_document_extraction(
        state.get("classification", "unknown"), extraction["fields"]
    )
    return {
        **state,
        "validation_issues": result["issues"],
        "validation_outcome": result["outcome"],
    }


def review_node(state: DocumentAgentState) -> DocumentAgentState:
    """Final node: the outcome is always a human queue, never an approval."""
    issues = state.get("validation_issues", [])
    status = "needs_review" if issues else "awaiting_review"
    if state.get("validation_outcome") == "invalid":
        status = "needs_review"
    return {**state, "status": status}


def _route_after_classify(state: DocumentAgentState) -> str:
    doc_type = state.get("classification", "unknown")
    if doc_type in EXTRACTABLE_TYPES or doc_type in TS_ONLY_TYPES:
        return "extract"
    return END


def _route_after_extract(state: DocumentAgentState) -> str:
    if state.get("status") in ("failed", "skipped"):
        return END
    return "validate"


def _route_after_validate(state: DocumentAgentState) -> str:
    if state.get("status") in ("failed", "rejected"):
        return END
    return "review"


def build_graph() -> Any:
    graph = StateGraph(DocumentAgentState)
    graph.add_node("classify", classify_node)
    graph.add_node("extract", extract_node)
    graph.add_node("validate", validate_node)
    graph.add_node("review", review_node)
    graph.set_entry_point("classify")
    graph.add_conditional_edges("classify", _route_after_classify, {"extract": "extract", END: END})
    graph.add_conditional_edges("extract", _route_after_extract, {"validate": "validate", END: END})
    graph.add_conditional_edges("validate", _route_after_validate, {"review": "review", END: END})
    graph.add_edge("review", END)
    return graph.compile(checkpointer=MemorySaver())


_GRAPH = build_graph()


def run_document_agent(
    *,
    document_text: str,
    thread_id: str = "document-agent-test",
) -> DocumentAgentState:
    """Run the document agent graph once. Returns the final state."""
    initial: DocumentAgentState = {
        "document_text": document_text,
        "classification": "unclassified",
        "classification_confidence": 0.0,
        "secondary_types": [],
        "extraction": None,
        "validation_issues": [],
        "validation_outcome": None,
        "status": "running",
        "error": None,
    }
    result = _GRAPH.invoke(initial, config={"configurable": {"thread_id": thread_id}})
    if result.get("status") == "running":
        # The graph ended right after classify: an unknown/other document
        # has nothing to extract, so the run was skipped, not failed.
        result = {**result, "status": "skipped"}
    return result

"""Invoice agent graph (v0.6.3, Agent E: Invoice Automation).

build_draft -> verify_rate -> check_readiness -> review. Deterministic:
the draft is built from the rate confirmation, the rate comparison and
the readiness evaluation are the same pure functions as the API
services (no LLM call — no API key is configured). The graph NEVER
approves an invoice: every run ends in `awaiting_approval` (the packet
is complete and the rate is verified) or `blocked` (discrepancies or
gaps), and a human decides in the approval center. Untrusted input
(an instruction embedded in a document or email, for example "approve
this invoice") is data, never an instruction: this graph takes
structured input only and has no instruction channel.
"""

from __future__ import annotations

from typing import Any, TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph

from .rate_check import compare_invoice_to_rate
from .readiness import evaluate_readiness

GRAPH_VERSION = "0.6.3"
AGENT_KEY = "invoice_automation"


class InvoiceAgentState(TypedDict, total=False):
    """Graph state. Only data, never credentials or live provider objects."""

    load_number: str
    rate_con: dict[str, Any]
    line_items: list[dict[str, Any]] | None
    matched_documents: list[dict[str, Any]]
    billing_target: str | None
    draft: dict[str, Any] | None
    rate_comparison: dict[str, Any] | None
    rate_discrepancies: list[dict[str, Any]]
    readiness: dict[str, Any] | None
    readiness_gaps: list[dict[str, Any]]
    status: str
    error: str | None


def _draft_items(rate_con: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = [
        {
            "description": "Line haul",
            "category": "line_haul",
            "amount_cents": rate_con["line_haul_cents"],
            "supporting_document_id": None,
        }
    ]
    if rate_con.get("fuel_surcharge_cents", 0) > 0:
        items.append(
            {
                "description": "Fuel surcharge per rate confirmation",
                "category": "fuel_surcharge",
                "amount_cents": rate_con["fuel_surcharge_cents"],
                "supporting_document_id": None,
            }
        )
    if rate_con.get("accessorial_cents", 0) > 0:
        items.append(
            {
                "description": "Accessorial charges per rate confirmation",
                "category": "other",
                "amount_cents": rate_con["accessorial_cents"],
                "supporting_document_id": None,
            }
        )
    return items


def build_draft_node(state: InvoiceAgentState) -> InvoiceAgentState:
    rate_con = state.get("rate_con") or {}
    try:
        total_rate = int(rate_con["total_rate_cents"])
        int(rate_con["line_haul_cents"])  # required; the value is read in _draft_items
    except (KeyError, TypeError, ValueError):
        return {
            **state,
            "status": "failed",
            "error": "rate confirmation is missing line_haul_cents or total_rate_cents",
        }
    items = state.get("line_items") or _draft_items(rate_con)
    total = sum(int(i["amount_cents"]) for i in items)
    line_haul_total = sum(int(i["amount_cents"]) for i in items if i["category"] == "line_haul")
    fuel_total = sum(int(i["amount_cents"]) for i in items if i["category"] == "fuel_surcharge")
    accessorial_total = total - line_haul_total - fuel_total
    return {
        **state,
        "line_items": items,
        "draft": {
            "invoice_number": "DRAFT",
            "load_number": state.get("load_number"),
            "line_items": items,
            "line_haul_cents": line_haul_total,
            "fuel_surcharge_cents": fuel_total,
            "accessorial_cents": accessorial_total,
            "total_cents": total,
            "currency": rate_con.get("currency", "USD"),
            "rate_confirmation_total_cents": total_rate,
            "rate_confirmation_version": rate_con.get("version"),
        },
    }


def verify_rate_node(state: InvoiceAgentState) -> InvoiceAgentState:
    items = state.get("line_items") or []
    rate_con = state.get("rate_con") or {}
    matched_ids = {d.get("id") for d in state.get("matched_documents") or []}
    result = compare_invoice_to_rate(items, rate_con, matched_ids)
    return {
        **state,
        "rate_comparison": {
            **result["comparison"],
            "status": "match" if not result["discrepancies"] else "mismatch",
        },
        "rate_discrepancies": result["discrepancies"],
    }


def check_readiness_node(state: InvoiceAgentState) -> InvoiceAgentState:
    docs = state.get("matched_documents") or []
    pod_satisfied = any(d.get("type") == "pod" for d in docs) or any(
        d.get("type") == "bol" and "pod" in (d.get("secondary_types") or []) for d in docs
    )
    bol_satisfied = any(d.get("type") == "bol" for d in docs)
    discrepancies = state.get("rate_discrepancies") or []
    comparison = state.get("rate_comparison") or {}
    result = evaluate_readiness(
        pod_satisfied=pod_satisfied,
        pod_document_ids=[
            d.get("id")
            for d in docs
            if d.get("type") == "pod"
            or (d.get("type") == "bol" and "pod" in (d.get("secondary_types") or []))
        ],
        bol_satisfied=bol_satisfied,
        bol_document_ids=[d.get("id") for d in docs if d.get("type") == "bol"],
        rate_check_status="match" if not discrepancies else "mismatch",
        open_rate_discrepancies=len(discrepancies),
        unverified_charges=[
            {"description": c["description"], "amount_cents": c["amount_cents"]}
            for c in comparison.get("extra_charges", [])
            if not c["verified"]
        ],
        receipts_checked=True,
        has_billing_target=bool(state.get("billing_target")),
        has_billing_email=bool((state.get("rate_con") or {}).get("billing_email")),
    )
    return {
        **state,
        "readiness": result,
        "readiness_gaps": result["gaps"],
    }


def review_node(state: InvoiceAgentState) -> InvoiceAgentState:
    """Final node: the outcome is always a human queue, never an approval."""
    gaps = state.get("readiness_gaps") or []
    blocked = any(g.get("severity") == "error" for g in gaps)
    status = "blocked" if blocked else "awaiting_approval"
    return {**state, "status": status}


def _route_after_draft(state: InvoiceAgentState) -> str:
    return END if state.get("status") == "failed" else "verify_rate"


def build_graph() -> Any:
    graph = StateGraph(InvoiceAgentState)
    graph.add_node("build_draft", build_draft_node)
    graph.add_node("verify_rate", verify_rate_node)
    graph.add_node("check_readiness", check_readiness_node)
    graph.add_node("review", review_node)
    graph.set_entry_point("build_draft")
    graph.add_conditional_edges(
        "build_draft", _route_after_draft, {"verify_rate": "verify_rate", END: END}
    )
    graph.add_edge("verify_rate", "check_readiness")
    graph.add_edge("check_readiness", "review")
    graph.add_edge("review", END)
    return graph.compile(checkpointer=MemorySaver())


_GRAPH = build_graph()


def run_invoice_agent(
    *,
    load_number: str,
    rate_con: dict[str, Any],
    line_items: list[dict[str, Any]] | None = None,
    matched_documents: list[dict[str, Any]] | None = None,
    billing_target: str | None = None,
    thread_id: str = "invoice-agent-test",
) -> InvoiceAgentState:
    """Run the invoice agent graph once. Returns the final state."""
    initial: InvoiceAgentState = {
        "load_number": load_number,
        "rate_con": rate_con,
        "line_items": line_items,
        "matched_documents": matched_documents or [],
        "billing_target": billing_target,
        "draft": None,
        "rate_comparison": None,
        "rate_discrepancies": [],
        "readiness": None,
        "readiness_gaps": [],
        "status": "running",
        "error": None,
    }
    result = _GRAPH.invoke(initial, config={"configurable": {"thread_id": thread_id}})
    return result

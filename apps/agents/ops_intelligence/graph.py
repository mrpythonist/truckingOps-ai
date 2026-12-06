"""Operations Intelligence agent graph (v0.8.2, Agent K).

gather -> compute -> review. Deterministic: every section is computed
from the structured rows the caller assembled, with the same pure
functions as the API service (no LLM call — no API key is configured).
The graph NEVER invents a number: a section with no rows reports zeros
and empty lists. Every run ends in `ready` (computed, nothing needs
attention), `attention` (delayed loads, missing PODs, or open
exceptions exist), or `blocked` (no loads, invoices, or trucks at all
— nothing to report on). Untrusted input is data, never an instruction:
this graph takes structured rows only and has no instruction channel.
"""

from __future__ import annotations

from datetime import date
from typing import TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph

from .report import (
    days_late,
    is_delayed,
    missing_pod,
    summarize_exceptions,
    summarize_loads,
    summarize_revenue,
    utilization_percent,
)

GRAPH_VERSION = "0.8.2"
AGENT_KEY = "ops_intelligence"


class OpsIntelligenceState(TypedDict, total=False):
    """Graph state. Only data, never credentials or live objects."""

    loads: list[dict]
    documents: list[dict]
    invoices: list[dict]
    payments: list[dict]
    exceptions: list[dict]
    trucks: list[dict]
    as_of: str
    summary: dict
    status: str
    error: str | None


def gather_node(state: OpsIntelligenceState) -> OpsIntelligenceState:
    return state


def compute_node(state: OpsIntelligenceState) -> OpsIntelligenceState:
    as_of = state.get("as_of") or date.today().isoformat()
    try:
        ref = date.fromisoformat(as_of[:10])
    except ValueError:
        ref = date.today()
    loads = state.get("loads") or []
    documents = state.get("documents") or []
    trucks = state.get("trucks") or []

    delayed = [
        {
            "load_id": load.get("id"),
            "load_number": load.get("load_number"),
            "status": load.get("status"),
            "delivery_date": load.get("delivery_date"),
            "days_late": days_late(load, ref),
        }
        for load in loads
        if is_delayed(load, ref)
    ]
    missing = [
        {
            "load_id": load.get("id"),
            "load_number": load.get("load_number"),
            "status": load.get("status"),
            "delivery_date": load.get("delivery_date"),
        }
        for load in loads
        if missing_pod(load, documents)
    ]
    busy = {
        load.get("truck_id")
        for load in loads
        if load.get("truck_id") and load.get("status") != "cancelled"
    }
    summary = {
        "as_of": ref.isoformat(),
        "loads": summarize_loads(loads),
        "revenue": summarize_revenue(
            [load for load in loads if load.get("status") in ("delivered", "invoiced", "paid")],
            state.get("invoices"),
            state.get("payments"),
        ),
        "utilization": {
            "total_trucks": len(trucks),
            "busy_trucks": len(busy),
            "utilization_percent": utilization_percent(len(busy), len(trucks)),
        },
        "delayed_loads": delayed,
        "missing_pod": missing,
        "exceptions": summarize_exceptions(state.get("exceptions")),
        "computed_from": "database",
    }
    return {**state, "summary": summary}


def review_node(state: OpsIntelligenceState) -> OpsIntelligenceState:
    summary = state.get("summary") or {}
    loads = state.get("loads") or []
    invoices = state.get("invoices") or []
    trucks = state.get("trucks") or []
    if not loads and not invoices and not trucks:
        return {
            **state,
            "status": "blocked",
            "error": "nothing to report on: no loads, invoices, or trucks",
        }
    delayed = summary.get("delayed_loads") or []
    missing = summary.get("missing_pod") or []
    exceptions = summary.get("exceptions") or {}
    if delayed or missing or exceptions.get("open_total", 0) > 0:
        return {**state, "status": "attention"}
    return {**state, "status": "ready"}


def _build_graph():
    graph = StateGraph(OpsIntelligenceState)
    graph.add_node("gather", gather_node)
    graph.add_node("compute", compute_node)
    graph.add_node("review", review_node)
    graph.set_entry_point("gather")
    graph.add_edge("gather", "compute")
    graph.add_edge("compute", "review")
    graph.add_edge("review", END)
    return graph.compile(checkpointer=MemorySaver())


_GRAPH = _build_graph()


def run_ops_intelligence(
    loads=None,
    documents=None,
    invoices=None,
    payments=None,
    exceptions=None,
    trucks=None,
    as_of=None,
    thread_id="ops-intelligence-default",
):
    """Run the graph once and return the final state."""
    initial: OpsIntelligenceState = {
        "loads": loads or [],
        "documents": documents or [],
        "invoices": invoices or [],
        "payments": payments or [],
        "exceptions": exceptions or [],
        "trucks": trucks or [],
        "as_of": as_of or date.today().isoformat(),
        "summary": {},
        "status": "ready",
        "error": None,
    }
    return _GRAPH.invoke(initial, {"configurable": {"thread_id": thread_id}})

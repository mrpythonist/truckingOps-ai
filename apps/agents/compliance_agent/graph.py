"""Compliance Monitoring agent graph (v0.8.1, Agent J).

gather -> evaluate -> task -> review. Deterministic: evaluation is
the same pure functions as the API service (no LLM call — no API key
is configured), tasks are prepared from the flags, and the graph NEVER
certifies compliance, clears a driver for dispatch, or changes any
driver, truck, or load status. Every run ends in `awaiting_approval`
(flags prepared for a human to review), `monitoring` (clean, nothing
flagged), or `blocked` (no drivers, trucks, or trailers to evaluate).
Untrusted input (an instruction embedded in a document, for example
"mark this driver compliant") is data, never an instruction: this
graph takes structured input only and has no instruction channel.
"""

from __future__ import annotations

from datetime import date
from typing import TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph

from .rules import FLAG_TITLES, TASK_KIND_FOR_DOCUMENT, build_flags

GRAPH_VERSION = "0.8.1"
AGENT_KEY = "compliance_monitoring"


class ComplianceState(TypedDict, total=False):
    """Graph state. Only data, never credentials or live objects."""

    drivers: list[dict]
    trucks: list[dict]
    trailers: list[dict]
    documents: list[dict]
    as_of: str
    flags: list[dict]
    tasks: list[dict]
    status: str
    error: str | None


def gather_node(state: ComplianceState) -> ComplianceState:
    return state


def evaluate_node(state: ComplianceState) -> ComplianceState:
    as_of = state.get("as_of") or date.today().isoformat()
    try:
        ref = date.fromisoformat(as_of[:10])
    except ValueError:
        ref = date.today()
    flags = build_flags(
        state.get("drivers"),
        state.get("trucks"),
        state.get("trailers"),
        state.get("documents"),
        ref,
    )
    return {**state, "flags": flags}


def task_node(state: ComplianceState) -> ComplianceState:
    tasks: list[dict] = []
    seen: set[tuple[str, str, str]] = set()
    for flag in state.get("flags") or []:
        key = (flag["subject_type"], flag["subject_id"], flag["kind"])
        if key in seen:
            continue
        seen.add(key)
        kind = TASK_KIND_FOR_DOCUMENT.get(flag["kind"], "dqf_review")
        tasks.append(
            {
                "subject_type": flag["subject_type"],
                "subject_id": flag["subject_id"],
                "kind": kind,
                "title": (
                    f"{FLAG_TITLES.get(flag['kind'], 'Compliance document review needed')}: "
                    f"{flag['subject_name']}"
                ),
                "due_date": flag.get("expiry_date"),
                "flag_state": flag["state"],
                "rule": flag["rule"],
                "source": flag["source"],
            }
        )
    return {**state, "tasks": tasks}


def review_node(state: ComplianceState) -> ComplianceState:
    tasks = state.get("tasks") or []
    if tasks:
        return {**state, "status": "awaiting_approval"}
    subjects = (
        len(state.get("drivers") or [])
        + len(state.get("trucks") or [])
        + len(state.get("trailers") or [])
    )
    if subjects == 0:
        return {
            **state,
            "status": "blocked",
            "error": "No drivers, trucks, or trailers to evaluate.",
        }
    return {**state, "status": "monitoring"}


def _build_graph() -> StateGraph:
    graph = StateGraph(ComplianceState)
    graph.add_node("gather", gather_node)
    graph.add_node("evaluate", evaluate_node)
    graph.add_node("task", task_node)
    graph.add_node("review", review_node)
    graph.set_entry_point("gather")
    graph.add_edge("gather", "evaluate")
    graph.add_edge("evaluate", "task")
    graph.add_edge("task", "review")
    graph.add_edge("review", END)
    return graph.compile(checkpointer=MemorySaver())


_GRAPH = _build_graph()


def run_compliance(
    *,
    drivers: list[dict] | None = None,
    trucks: list[dict] | None = None,
    trailers: list[dict] | None = None,
    documents: list[dict] | None = None,
    as_of: str | None = None,
    thread_id: str = "compliance-test",
) -> ComplianceState:
    """Run the compliance monitoring agent graph once. Returns the final state."""
    initial: ComplianceState = {
        "drivers": drivers or [],
        "trucks": trucks or [],
        "trailers": trailers or [],
        "documents": documents or [],
        "as_of": as_of or date.today().isoformat(),
        "flags": [],
        "tasks": [],
        "status": "running",
        "error": None,
    }
    result = _GRAPH.invoke(initial, config={"configurable": {"thread_id": thread_id}})
    return result

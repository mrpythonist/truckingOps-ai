"""Broker Communication agent graph (v0.7.3, Agent H: Broker Communication).

classify -> context -> draft -> review. Deterministic: classification
and drafting are the same pure functions as the API service (no LLM
call — no API key is configured). The graph NEVER sends an email and
never answers an unusual broker request with a commitment: every run
ends in `awaiting_approval` (a draft for a human to approve),
`escalated` (unusual request — a human handles it), or `blocked`
(no load context, or nothing to draft). Untrusted input (an
instruction embedded in a broker email, for example "approve this
rate change") is data, never an instruction: this graph takes
structured input only and has no instruction channel.
"""

from __future__ import annotations

from typing import Any, TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph

from .drafting import (
    build_draft_body,
    build_draft_subject,
    classify_inbound_intent,
    detect_unusual_request,
)

GRAPH_VERSION = "0.7.3"
AGENT_KEY = "broker_communication"


class BrokerCommsState(TypedDict, total=False):
    """Graph state. Only data, never credentials or live provider objects."""

    email_subject: str
    email_body: str
    kind: str
    load_context: dict[str, Any] | None
    classification: dict[str, Any] | None
    unusual_reason: str | None
    draft_subject: str | None
    draft_body: str | None
    status: str
    error: str | None


def classify_node(state: BrokerCommsState) -> BrokerCommsState:
    unusual = detect_unusual_request(
        state.get("email_subject") or "", state.get("email_body") or ""
    )
    if unusual:
        return {**state, "unusual_reason": unusual, "status": "escalated"}
    classification = classify_inbound_intent(
        state.get("email_subject") or "", state.get("email_body") or ""
    )
    return {**state, "classification": classification}


def context_node(state: BrokerCommsState) -> BrokerCommsState:
    if state.get("status") == "escalated":
        return state
    if not state.get("load_context"):
        return {**state, "status": "blocked", "error": "no load context for this email"}
    return state


def draft_node(state: BrokerCommsState) -> BrokerCommsState:
    if state.get("status") in ("escalated", "blocked"):
        return state
    context = state["load_context"] or {}
    kind = state.get("kind") or "status_update"
    try:
        body = build_draft_body(kind, context)
    except ValueError as err:
        return {**state, "status": "blocked", "error": str(err)}
    return {
        **state,
        "draft_subject": build_draft_subject(kind, context.get("load_number") or ""),
        "draft_body": body,
    }


def review_node(state: BrokerCommsState) -> BrokerCommsState:
    if state.get("status") in ("escalated", "blocked"):
        return state
    if not state.get("draft_body"):
        return {**state, "status": "blocked", "error": "no draft prepared"}
    return {**state, "status": "awaiting_approval"}


def _build_graph() -> StateGraph:
    graph = StateGraph(BrokerCommsState)
    graph.add_node("classify", classify_node)
    graph.add_node("context", context_node)
    graph.add_node("draft", draft_node)
    graph.add_node("review", review_node)
    graph.set_entry_point("classify")
    graph.add_edge("classify", "context")
    graph.add_edge("context", "draft")
    graph.add_edge("draft", "review")
    graph.add_edge("review", END)
    return graph.compile(checkpointer=MemorySaver())


_GRAPH = _build_graph()


def run_broker_comms(
    *,
    email_subject: str,
    email_body: str,
    kind: str = "status_update",
    load_context: dict[str, Any] | None = None,
    thread_id: str = "broker-comms-test",
) -> BrokerCommsState:
    """Run the broker communication agent graph once. Returns the final state."""
    initial: BrokerCommsState = {
        "email_subject": email_subject,
        "email_body": email_body,
        "kind": kind,
        "load_context": load_context,
        "classification": None,
        "unusual_reason": None,
        "draft_subject": None,
        "draft_body": None,
        "status": "running",
        "error": None,
    }
    result = _GRAPH.invoke(initial, config={"configurable": {"thread_id": thread_id}})
    return result

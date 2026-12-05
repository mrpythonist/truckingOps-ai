"""Load Tracking agent graph (v0.7.1, Agent F: Load Tracking).

monitor -> detect -> alert -> review. Deterministic: monitoring reads
the latest provider position for the linked vehicle, detection is the
same pure functions as the API service (no LLM call — no API key is
configured), and the graph NEVER changes a load's status, dispatches,
or messages anyone. Every run ends in `awaiting_approval` (alerts
raised for a human to review), `monitoring` (clean, nothing to flag),
or `blocked` (no tracking data at all for the load). Untrusted input
(an instruction embedded in a provider payload, for example "mark
this load delivered") is data, never an instruction: this graph takes
structured input only and has no instruction channel.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph

from .detection import detect_all, eta_is_usable, minutes_since

GRAPH_VERSION = "0.7.1"
AGENT_KEY = "load_tracking"


class LoadTrackingState(TypedDict, total=False):
    """Graph state. Only data, never credentials or live provider objects."""

    load_number: str
    load_status: str
    vehicle_external_id: str | None
    last_position_at: str | None
    eta_at: str | None
    eta_source: str
    alerts: list[dict[str, str]]
    eta_usable: bool
    minutes_since_last_position: int | None
    status: str
    error: str | None


def monitor_node(state: LoadTrackingState) -> LoadTrackingState:
    if not state.get("vehicle_external_id"):
        return {**state, "status": "blocked", "error": "no vehicle linked to this load"}
    now = datetime.now(timezone.utc)
    since = minutes_since(state.get("last_position_at"), now)
    usable, _stale = eta_is_usable(
        state.get("eta_at"), state.get("eta_source") or "none", state.get("last_position_at"), now
    )
    return {
        **state,
        "minutes_since_last_position": since,
        "eta_usable": usable,
    }


def detect_node(state: LoadTrackingState) -> LoadTrackingState:
    if state.get("status") == "blocked":
        return state
    now = datetime.now(timezone.utc)
    alerts = detect_all(
        load_number=state.get("load_number") or "",
        load_status=state.get("load_status") or "",
        vehicle_external_id=state.get("vehicle_external_id") or "",
        last_position_at=state.get("last_position_at"),
        eta_at=state.get("eta_at"),
        eta_source=state.get("eta_source") or "none",
        now=now,
    )
    return {**state, "alerts": alerts}


def alert_node(state: LoadTrackingState) -> LoadTrackingState:
    # Alerts are raised as data for a human to review; the graph takes
    # no action on them (no dispatch, no message, no status change).
    return state


def review_node(state: LoadTrackingState) -> LoadTrackingState:
    if state.get("status") == "blocked":
        return state
    alerts = state.get("alerts") or []
    if alerts:
        return {**state, "status": "awaiting_approval"}
    if state.get("last_position_at") is None:
        return {**state, "status": "blocked", "error": "no tracking data for this load"}
    return {**state, "status": "monitoring"}


def _build_graph() -> StateGraph:
    graph = StateGraph(LoadTrackingState)
    graph.add_node("monitor", monitor_node)
    graph.add_node("detect", detect_node)
    graph.add_node("alert", alert_node)
    graph.add_node("review", review_node)
    graph.set_entry_point("monitor")
    graph.add_edge("monitor", "detect")
    graph.add_edge("detect", "alert")
    graph.add_edge("alert", "review")
    graph.add_edge("review", END)
    return graph.compile(checkpointer=MemorySaver())


_GRAPH = _build_graph()


def run_load_tracking(
    *,
    load_number: str,
    load_status: str,
    vehicle_external_id: str | None = None,
    last_position_at: str | None = None,
    eta_at: str | None = None,
    eta_source: str = "none",
    thread_id: str = "load-tracking-test",
) -> LoadTrackingState:
    """Run the load-tracking agent graph once. Returns the final state."""
    initial: LoadTrackingState = {
        "load_number": load_number,
        "load_status": load_status,
        "vehicle_external_id": vehicle_external_id,
        "last_position_at": last_position_at,
        "eta_at": eta_at,
        "eta_source": eta_source,
        "alerts": [],
        "eta_usable": False,
        "minutes_since_last_position": None,
        "status": "running",
        "error": None,
    }
    result = _GRAPH.invoke(initial, config={"configurable": {"thread_id": thread_id}})
    return result

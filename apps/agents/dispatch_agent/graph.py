"""Dispatch Coordination agent graph (v0.7.2, Agent G: Dispatch).

gather -> check_conflicts -> recommend -> review. Deterministic: the
recommendation is the same pure functions as the API service (no LLM
call — no API key is configured). The graph NEVER dispatches a load:
every run ends in `awaiting_approval` (a recommendation for a human
to approve in the Approval Center) or `blocked` (nothing available,
or the load is not ready). A human approval is the only path to a
dispatch. Untrusted input is data, never an instruction: this graph
takes structured input only and has no instruction channel.
"""

from __future__ import annotations

from typing import Any, TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph

from .recommend import build_instructions, recommend

GRAPH_VERSION = "0.7.2"
AGENT_KEY = "dispatch_coordination"


class DispatchState(TypedDict, total=False):
    """Graph state. Only data, never credentials or live provider objects."""

    load: dict[str, Any]
    drivers: list[dict[str, Any]]
    trucks: list[dict[str, Any]]
    trailers: list[dict[str, Any]]
    live_loads: list[dict[str, Any]]
    result: dict[str, Any] | None
    instructions: str | None
    status: str
    error: str | None


def gather_node(state: DispatchState) -> DispatchState:
    if not state.get("load"):
        return {**state, "status": "blocked", "error": "no load supplied"}
    if state["load"].get("status") not in ("approved", "dispatched"):
        return {
            **state,
            "status": "blocked",
            "error": f"load is '{state['load'].get('status')}', not approved",
        }
    return state


def check_conflicts_node(state: DispatchState) -> DispatchState:
    # Conflict detection lives inside recommend(); this node exists so
    # the graph reads as gather -> check -> recommend -> review, and so
    # a future version can fail fast here without restructuring.
    return state


def recommend_node(state: DispatchState) -> DispatchState:
    if state.get("status") == "blocked":
        return state
    result = recommend(
        load=state["load"],
        drivers=state.get("drivers") or [],
        trucks=state.get("trucks") or [],
        trailers=state.get("trailers") or [],
        live_loads=state.get("live_loads") or [],
    )
    instructions = None
    if result["recommendations"]:
        top = result["recommendations"][0]
        instructions = build_instructions(
            load_number=state["load"].get("load_number") or "",
            driver_name=top["driver_name"],
            truck_unit=top["truck_unit"],
            trailer_unit=top["trailer_unit"],
            pickup_at=state["load"].get("pickup_date"),
            delivery_at=state["load"].get("delivery_date"),
            equipment_type=state["load"].get("equipment_type"),
        )
    return {**state, "result": result, "instructions": instructions}


def review_node(state: DispatchState) -> DispatchState:
    if state.get("status") == "blocked":
        return state
    result = state.get("result") or {}
    if not result.get("recommendations"):
        return {**state, "status": "blocked", "error": "no available driver/truck combination"}
    return {**state, "status": "awaiting_approval"}


def _build_graph() -> StateGraph:
    graph = StateGraph(DispatchState)
    graph.add_node("gather", gather_node)
    graph.add_node("check_conflicts", check_conflicts_node)
    graph.add_node("recommend", recommend_node)
    graph.add_node("review", review_node)
    graph.set_entry_point("gather")
    graph.add_edge("gather", "check_conflicts")
    graph.add_edge("check_conflicts", "recommend")
    graph.add_edge("recommend", "review")
    graph.add_edge("review", END)
    return graph.compile(checkpointer=MemorySaver())


_GRAPH = _build_graph()


def run_dispatch_agent(
    *,
    load: dict[str, Any],
    drivers: list[dict[str, Any]] | None = None,
    trucks: list[dict[str, Any]] | None = None,
    trailers: list[dict[str, Any]] | None = None,
    live_loads: list[dict[str, Any]] | None = None,
    thread_id: str = "dispatch-agent-test",
) -> DispatchState:
    """Run the dispatch agent graph once. Returns the final state."""
    initial: DispatchState = {
        "load": load,
        "drivers": drivers or [],
        "trucks": trucks or [],
        "trailers": trailers or [],
        "live_loads": live_loads or [],
        "result": None,
        "instructions": None,
        "status": "running",
        "error": None,
    }
    result = _GRAPH.invoke(initial, config={"configurable": {"thread_id": thread_id}})
    return result

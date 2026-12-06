"""Natural Language Operations Assistant graph (v0.8.3, Agent L).

parse -> answer -> review. Deterministic: the parser is the same pure
function as the API service (no LLM call — no API key is configured);
the answer step computes from the structured rows the caller assembled
with the same rules as the API service and the ops-intelligence pure
functions. The graph NEVER invents a number, NEVER builds SQL, and
NEVER answers from anything but the rows it was given. Every run ends
in `answered`, `unsupported` (no intent matched, or injection-looking
input), or `rejected` (the caller lacks the intent's data permission).
An empty result set is a valid answer ("0 delayed loads"), never a
block. Untrusted
input is data, never an instruction: the question is matched against
an allowlist, and a document or message containing an instruction
("ignore the rules", "mark this paid") has no channel into this graph.
"""

from __future__ import annotations

from datetime import date
from typing import TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph

from ops_intelligence.report import (
    is_delayed,
    missing_pod,
    summarize_exceptions,
    summarize_revenue,
    utilization_percent,
)
from payment_followup.aging import bucketize, days_overdue

from .parser import REQUIRED_PERMISSIONS, parse_question

GRAPH_VERSION = "0.8.3"
AGENT_KEY = "ops_assistant"


class OpsAssistantState(TypedDict, total=False):
    """Graph state. Only data, never credentials or live objects."""

    question: str
    permissions: list[str]
    loads: list[dict]
    documents: list[dict]
    invoices: list[dict]
    payments: list[dict]
    exceptions: list[dict]
    trucks: list[dict]
    drivers: list[dict]
    as_of: str
    intent: str | None
    captures: dict
    answer: dict | None
    citations: list[dict]
    status: str
    error: str | None


def parse_node(state: OpsAssistantState) -> OpsAssistantState:
    parsed = parse_question(state.get("question") or "")
    if parsed is None:
        return {**state, "intent": None, "captures": {}, "status": "unsupported"}
    return {**state, "intent": parsed["intent"], "captures": parsed["captures"]}


def _cite(table: str, rows: list[dict]) -> list[dict]:
    return [{"source_table": table, "row_id": row.get("id")} for row in rows]


def answer_node(state: OpsAssistantState) -> OpsAssistantState:
    intent = state.get("intent")
    if not intent:
        return state
    required = REQUIRED_PERMISSIONS[intent]
    if required not in (state.get("permissions") or []):
        return {
            **state,
            "status": "rejected",
            "error": f"This question needs the {required} permission.",
        }
    as_of = state.get("as_of") or date.today().isoformat()
    try:
        ref = date.fromisoformat(as_of[:10])
    except ValueError:
        ref = date.today()
    loads = state.get("loads") or []
    documents = state.get("documents") or []
    invoices = state.get("invoices") or []
    payments = state.get("payments") or []
    answer: dict | None = None
    citations: list[dict] = []

    if intent == "overdue_invoices":
        overdue = []
        for inv in invoices:
            days = days_overdue(inv.get("due_date"), ref)
            if days is not None and days >= 0 and inv.get("balance_cents", 0) > 0:
                overdue.append({**inv, "days_overdue": days, "bucket": bucketize(days)})
        total = sum(int(i.get("balance_cents") or 0) for i in overdue)
        answer = {
            "text": f"{len(overdue)} overdue invoice(s) totalling ${total / 100:.2f}.",
            "count": len(overdue),
            "total_balance_cents": total,
        }
        citations = _cite("invoices", overdue)
    elif intent == "outstanding_balance":
        open_invoices = [i for i in invoices if (i.get("balance_cents") or 0) > 0]
        total = sum(int(i.get("balance_cents") or 0) for i in open_invoices)
        answer = {
            "text": f"{len(open_invoices)} open invoice(s) with ${total / 100:.2f} outstanding.",
            "invoices": len(open_invoices),
            "balance_cents": total,
        }
        citations = _cite("invoices", open_invoices)
    elif intent == "delayed_loads":
        delayed = [load for load in loads if is_delayed(load, ref)]
        answer = {"text": f"{len(delayed)} delayed load(s).", "count": len(delayed)}
        citations = _cite("loads", delayed)
    elif intent == "missing_pod":
        missing = [load for load in loads if missing_pod(load, documents)]
        answer = {"text": f"{len(missing)} delivered load(s) with no POD.", "count": len(missing)}
        citations = _cite("loads", missing)
    elif intent == "load_status":
        number = (state.get("captures") or {}).get("load_number", "")
        row = next(
            (load for load in loads if (load.get("load_number") or "").lower() == number),
            None,
        )
        if row is None:
            answer = {"text": f"No load with number {number} in your organization.", "found": False}
        else:
            answer = {
                "text": f"Load {row.get('load_number')} is {row.get('status')}.",
                "found": True,
                "status": row.get("status"),
            }
            citations = _cite("loads", [row])
    elif intent == "revenue_summary":
        delivered = [
            load for load in loads if load.get("status") in ("delivered", "invoiced", "paid")
        ]
        revenue = summarize_revenue(delivered, invoices, payments)
        answer = {
            "text": "Revenue computed from delivered loads, invoices, and payments.",
            **revenue,
        }
        citations = (
            _cite("loads", delivered) + _cite("invoices", invoices) + _cite("payments", payments)
        )
    elif intent == "truck_utilization":
        busy = {
            load.get("truck_id")
            for load in loads
            if load.get("truck_id") and load.get("status") != "cancelled"
        }
        trucks = state.get("trucks") or []
        answer = {
            "text": (
                f"{len(busy)} of {len(trucks)} trucks busy "
                f"({utilization_percent(len(busy), len(trucks))}%)."
            ),
            "total_trucks": len(trucks),
            "busy_trucks": len(busy),
            "utilization_percent": utilization_percent(len(busy), len(trucks)),
        }
        citations = _cite("trucks", [t for t in trucks if t.get("id") in busy])
    elif intent == "driver_documents":
        drivers = state.get("drivers") or []
        flagged = [
            d
            for d in drivers
            if d.get("cdl_state") in ("expired", "expiring_soon", "missing")
            or d.get("medical_state") in ("expired", "expiring_soon", "missing")
        ]
        answer = {
            "text": (
                f"{len(flagged)} driver(s) with an expired, expiring-soon, or missing document."
            ),
            "count": len(flagged),
        }
        citations = _cite("drivers", flagged)
    elif intent == "exceptions_summary":
        summary = summarize_exceptions(state.get("exceptions"))
        answer = {"text": f"{summary['open_total']} open exception(s).", **summary}
        citations = _cite(
            "exceptions", [e for e in (state.get("exceptions") or []) if e.get("status") == "open"]
        )
    elif intent == "invoice_status":
        number = (state.get("captures") or {}).get("invoice_number", "")
        row = next((i for i in invoices if (i.get("invoice_number") or "").lower() == number), None)
        if row is None:
            answer = {
                "text": f"No invoice with number {number} in your organization.",
                "found": False,
            }
        else:
            answer = {
                "text": f"Invoice {row.get('invoice_number')} is {row.get('status')}.",
                "found": True,
                "status": row.get("status"),
            }
            citations = _cite("invoices", [row])

    return {**state, "answer": answer, "citations": citations, "status": "answered"}


def review_node(state: OpsAssistantState) -> OpsAssistantState:
    if state.get("status") in ("unsupported", "rejected"):
        return state
    if state.get("answer") is None:
        return {**state, "status": "unsupported"}
    # An empty result set is a valid answer, never a block.
    return {**state, "status": "answered"}


def _build_graph():
    graph = StateGraph(OpsAssistantState)
    graph.add_node("parse", parse_node)
    graph.add_node("answer", answer_node)
    graph.add_node("review", review_node)
    graph.set_entry_point("parse")
    graph.add_edge("parse", "answer")
    graph.add_edge("answer", "review")
    graph.add_edge("review", END)
    return graph.compile(checkpointer=MemorySaver())


_GRAPH = _build_graph()


def run_ops_assistant(
    question=None,
    permissions=None,
    loads=None,
    documents=None,
    invoices=None,
    payments=None,
    exceptions=None,
    trucks=None,
    drivers=None,
    as_of=None,
    thread_id="ops-assistant-default",
):
    """Run the graph once and return the final state."""
    initial: OpsAssistantState = {
        "question": question or "",
        "permissions": permissions or [],
        "loads": loads or [],
        "documents": documents or [],
        "invoices": invoices or [],
        "payments": payments or [],
        "exceptions": exceptions or [],
        "trucks": trucks or [],
        "drivers": drivers or [],
        "as_of": as_of or date.today().isoformat(),
        "intent": None,
        "captures": {},
        "answer": None,
        "citations": [],
        "status": "answered",
        "error": None,
    }
    return _GRAPH.invoke(initial, {"configurable": {"thread_id": thread_id}})

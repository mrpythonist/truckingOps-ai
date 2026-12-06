"""Payment Follow-up agent graph (v0.8.0, Agent I).

gather -> identify -> draft -> review. Deterministic: aging is the same
pure functions as the API service (no LLM call — no API key is
configured), drafts are built from the invoice rows the caller passes
in, and the graph NEVER sends a message, changes an invoice status, or
escalates a dispute. Every run ends in `awaiting_approval` (drafts
prepared for a human to review), `clean` (nothing overdue), or
`blocked` (no usable invoice rows: missing due date, no balance due,
or no billing email). Untrusted input (an instruction embedded in a
broker email, for example "write off this invoice") is data, never an
instruction: this graph takes structured input only and has no
instruction channel.
"""

from __future__ import annotations

from datetime import date
from typing import TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph

from .aging import (
    OVERDUE_BUCKETS,
    balance_due,
    bucketize,
    build_followup_text,
    days_overdue,
)

GRAPH_VERSION = "0.8.0"
AGENT_KEY = "payment_followup"


class PaymentFollowupState(TypedDict, total=False):
    """Graph state. Only data, never credentials or live objects."""

    invoices: list[dict]
    as_of: str
    aged: list[dict]
    overdue: list[dict]
    drafts: list[dict]
    blocked_reasons: list[str]
    status: str
    error: str | None


def gather_node(state: PaymentFollowupState) -> PaymentFollowupState:
    return state


def identify_node(state: PaymentFollowupState) -> PaymentFollowupState:
    as_of = state.get("as_of") or date.today().isoformat()
    try:
        ref = date.fromisoformat(as_of[:10])
    except ValueError:
        ref = date.today()
    aged: list[dict] = []
    overdue: list[dict] = []
    blocked: list[str] = []
    for row in state.get("invoices") or []:
        total = int(row.get("total_cents") or 0)
        paid = int(row.get("paid_cents") or 0)
        balance = balance_due(total, paid)
        days = days_overdue(row.get("due_date"), ref)
        bucket = bucketize(days)
        aged.append(
            {
                "invoice_id": row.get("invoice_id"),
                "invoice_number": row.get("invoice_number"),
                "balance_cents": balance,
                "days_overdue": days,
                "bucket": bucket,
            }
        )
        if bucket in OVERDUE_BUCKETS and balance > 0:
            overdue.append(row)
        elif bucket == "unaged":
            blocked.append(f"Invoice {row.get('invoice_number')}: no due date, cannot age.")
        # A zero balance is not a block: there is simply nothing to
        # collect, so the invoice stays out of `overdue` with no reason.
    return {**state, "aged": aged, "overdue": overdue, "blocked_reasons": blocked}


def draft_node(state: PaymentFollowupState) -> PaymentFollowupState:
    as_of = state.get("as_of") or date.today().isoformat()
    try:
        ref = date.fromisoformat(as_of[:10])
    except ValueError:
        ref = date.today()
    drafts: list[dict] = []
    blocked = list(state.get("blocked_reasons") or [])
    for row in state.get("overdue") or []:
        total = int(row.get("total_cents") or 0)
        paid = int(row.get("paid_cents") or 0)
        days = days_overdue(row.get("due_date"), ref)
        if days is None or days < 0:
            continue
        if not row.get("billing_email"):
            blocked.append(f"Invoice {row.get('invoice_number')}: no billing email on file.")
            continue
        text = build_followup_text(
            "reminder",
            invoice_number=row.get("invoice_number") or "",
            load_number=row.get("load_number"),
            broker_name=row.get("broker_name"),
            customer_name=row.get("customer_name"),
            total_cents=total,
            paid_cents=paid,
            due_date=str(row.get("due_date")),
            days=days,
            currency=row.get("currency") or "USD",
        )
        drafts.append(
            {
                "invoice_id": row.get("invoice_id"),
                "invoice_number": row.get("invoice_number"),
                "kind": "reminder",
                "recipient": row.get("billing_email"),
                "subject": text["subject"],
                "body": text["body"],
                "days_overdue": days,
            }
        )
    return {**state, "drafts": drafts, "blocked_reasons": blocked}


def review_node(state: PaymentFollowupState) -> PaymentFollowupState:
    drafts = state.get("drafts") or []
    overdue = state.get("overdue") or []
    blocked = state.get("blocked_reasons") or []
    if drafts:
        return {**state, "status": "awaiting_approval"}
    if blocked:
        return {
            **state,
            "status": "blocked",
            "error": "Overdue invoices exist but no draft could be prepared.",
        }
    if not overdue:
        return {**state, "status": "clean"}
    return {
        **state,
        "status": "blocked",
        "error": "Overdue invoices exist but no draft could be prepared.",
    }


def _build_graph() -> StateGraph:
    graph = StateGraph(PaymentFollowupState)
    graph.add_node("gather", gather_node)
    graph.add_node("identify", identify_node)
    graph.add_node("draft", draft_node)
    graph.add_node("review", review_node)
    graph.set_entry_point("gather")
    graph.add_edge("gather", "identify")
    graph.add_edge("identify", "draft")
    graph.add_edge("draft", "review")
    graph.add_edge("review", END)
    return graph.compile(checkpointer=MemorySaver())


_GRAPH = _build_graph()


def run_payment_followup(
    *,
    invoices: list[dict] | None = None,
    as_of: str | None = None,
    thread_id: str = "payment-followup-test",
) -> PaymentFollowupState:
    """Run the payment follow-up agent graph once. Returns the final state."""
    initial: PaymentFollowupState = {
        "invoices": invoices or [],
        "as_of": as_of or date.today().isoformat(),
        "aged": [],
        "overdue": [],
        "drafts": [],
        "blocked_reasons": [],
        "status": "running",
        "error": None,
    }
    result = _GRAPH.invoke(initial, config={"configurable": {"thread_id": thread_id}})
    return result

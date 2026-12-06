"""Tests for the payment follow-up agent graph (v0.8.0, Agent I).

The graph is deterministic: aging is the same pure functions as the API
service, drafts are built from the invoice rows the caller passes in,
and every run ends in awaiting_approval (drafts for a human),
clean (nothing overdue), or blocked (no draft could be prepared) —
never an automatic send, invoice change, or dispute escalation.
"""

from datetime import date, timedelta

from fastapi.testclient import TestClient

from main import app
from payment_followup.aging import (
    balance_due,
    bucketize,
    build_followup_text,
    days_overdue,
)
from payment_followup.graph import run_payment_followup

TODAY = date.today()


def _iso(days_ago: int) -> str:
    return (TODAY - timedelta(days=days_ago)).isoformat()


def _invoice(number: str, days_ago: int | None, total: int = 270000, paid: int = 0) -> dict:
    return {
        "invoice_id": f"inv-{number}",
        "invoice_number": f"INV-{number}",
        "load_number": f"LD-{number}",
        "broker_name": "ACME Freight Brokers LLC",
        "customer_name": "Acme Distribution Inc",
        "total_cents": total,
        "paid_cents": paid,
        "currency": "USD",
        "due_date": _iso(days_ago) if days_ago is not None else None,
        "billing_email": "billing@acme-broker.example",
    }


def test_bucket_boundaries():
    assert bucketize(None) == "unaged"
    assert bucketize(-5) == "not_due"
    assert bucketize(0) == "0_30"
    assert bucketize(30) == "0_30"
    assert bucketize(31) == "31_45"
    assert bucketize(45) == "31_45"
    assert bucketize(46) == "46_60"
    assert bucketize(60) == "46_60"
    assert bucketize(61) == "61_plus"
    assert bucketize(400) == "61_plus"


def test_balance_never_goes_negative():
    assert balance_due(270000, 70000) == 200000
    assert balance_due(270000, 270000) == 0
    assert balance_due(270000, 300000) == 0


def test_days_overdue_counts_from_the_real_due_date():
    assert days_overdue(_iso(10), TODAY) == 10
    assert days_overdue(_iso(-5), TODAY) == -5
    assert days_overdue(None, TODAY) is None
    assert days_overdue("not-a-date", TODAY) is None


def test_draft_text_uses_real_facts_only():
    text = build_followup_text(
        "reminder",
        invoice_number="INV-1001",
        load_number="LD-1001",
        broker_name="ACME Freight Brokers LLC",
        customer_name=None,
        total_cents=270000,
        paid_cents=70000,
        due_date=_iso(10),
        days=10,
    )
    assert "INV-1001" in text["subject"]
    assert "USD 2000.00" in text["subject"]
    assert "10 days overdue" in text["subject"]
    assert "Balance due: USD 2000.00" in text["body"]
    assert "Paid to date: USD 700.00" in text["body"]
    assert "LD-1001" in text["body"]


def test_overdue_invoices_produce_drafts_awaiting_approval():
    result = run_payment_followup(
        invoices=[_invoice("1001", 10, paid=70000), _invoice("1002", 45)],
        as_of=TODAY.isoformat(),
        thread_id="pay-drafts",
    )
    assert result["status"] == "awaiting_approval"
    assert len(result["drafts"]) == 2
    assert result["drafts"][0]["recipient"] == "billing@acme-broker.example"
    assert "USD 2000.00" in result["drafts"][0]["subject"]
    assert result["drafts"][1]["days_overdue"] == 45
    assert result["aged"][0]["bucket"] == "0_30"
    assert result["aged"][1]["bucket"] == "31_45"


def test_nothing_overdue_is_clean():
    result = run_payment_followup(
        invoices=[_invoice("1001", -5), _invoice("1002", 0, paid=270000)],
        as_of=TODAY.isoformat(),
        thread_id="pay-clean",
    )
    assert result["status"] == "clean"
    assert result["drafts"] == []


def test_no_due_date_is_blocked_not_aged():
    result = run_payment_followup(
        invoices=[_invoice("1001", None)],
        as_of=TODAY.isoformat(),
        thread_id="pay-nodue",
    )
    assert result["status"] == "blocked"
    assert result["aged"][0]["bucket"] == "unaged"
    assert any("no due date" in r for r in result["blocked_reasons"])


def test_no_billing_email_is_blocked_never_invented():
    row = _invoice("1001", 10)
    row["billing_email"] = None
    result = run_payment_followup(
        invoices=[row],
        as_of=TODAY.isoformat(),
        thread_id="pay-noemail",
    )
    assert result["status"] == "blocked"
    assert result["drafts"] == []
    assert any("no billing email" in r for r in result["blocked_reasons"])


def test_fully_paid_overdue_invoice_produces_no_draft():
    result = run_payment_followup(
        invoices=[_invoice("1001", 30, paid=270000)],
        as_of=TODAY.isoformat(),
        thread_id="pay-paid",
    )
    assert result["status"] == "clean"
    assert result["drafts"] == []
    assert result["aged"][0]["balance_cents"] == 0


def test_endpoint_runs_the_graph():
    client = TestClient(app)
    res = client.post(
        "/agents/payment-followup/run",
        json={"invoices": [_invoice("1001", 10)], "as_of": TODAY.isoformat()},
    )
    assert res.status_code == 200
    assert res.json()["agent"] == "payment_followup"
    assert res.json()["version"] == "0.8.0"
    assert res.json()["status"] == "awaiting_approval"
    assert len(res.json()["drafts"]) == 1

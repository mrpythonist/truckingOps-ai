"""Tests for the Operations Intelligence agent (v0.8.2, Agent K).

Pure-function rules mirror the API service; the graph tests exercise
gather -> compute -> review end to end through the HTTP endpoint.
"""

from datetime import date, timedelta

from fastapi.testclient import TestClient

from main import app
from ops_intelligence.graph import AGENT_KEY
from ops_intelligence.report import (
    days_late,
    has_pod,
    is_delayed,
    missing_pod,
    summarize_exceptions,
    summarize_loads,
    summarize_revenue,
    utilization_percent,
)

client = TestClient(app)
TODAY = date.today()
YESTERDAY = (TODAY - timedelta(days=1)).isoformat()
TOMORROW = (TODAY + timedelta(days=1)).isoformat()


def _load(load_id="L1", **overrides):
    row = {
        "id": load_id,
        "load_number": "LD-1",
        "status": "delivered",
        "delivery_date": TODAY.isoformat(),
        "total_rate_cents": 270_000,
        "truck_id": None,
    }
    row.update(overrides)
    return row


def test_delayed_load_rules():
    assert is_delayed(_load(status="in_transit", delivery_date=YESTERDAY)) is True
    assert days_late(_load(status="in_transit", delivery_date=YESTERDAY)) == 1
    # Delivered loads are never delayed, however old the date.
    assert is_delayed(_load(status="delivered", delivery_date=YESTERDAY)) is False
    # No delivery date: never delayed — there is no date to be late by.
    assert is_delayed(_load(status="in_transit", delivery_date=None)) is False
    # Future delivery: not delayed.
    assert is_delayed(_load(status="in_transit", delivery_date=TOMORROW)) is False
    # Cancelled: never delayed.
    assert is_delayed(_load(status="cancelled", delivery_date=YESTERDAY)) is False


def test_missing_pod_rules():
    docs = [{"load_id": "L1", "type": "pod"}]
    assert missing_pod(_load(), docs) is False
    assert missing_pod(_load(), []) is True
    assert has_pod("L1", docs) is True
    assert has_pod("L2", docs) is False
    # Undelivered loads are excluded — the POD cannot exist yet.
    assert missing_pod(_load(status="in_transit", delivery_date=YESTERDAY), []) is False


def test_utilization_percent():
    assert utilization_percent(1, 2) == 50.0
    assert utilization_percent(0, 0) == 0.0
    assert utilization_percent(3, 3) == 100.0
    assert utilization_percent(1, 3) == 33.33


def test_summarize_loads():
    loads = [
        _load("L1", status="delivered"),
        _load("L2", status="in_transit"),
        _load("L3", status="dispatched"),
        _load("L4", status="cancelled"),
    ]
    summary = summarize_loads(loads)
    assert summary["total"] == 4
    assert summary["delivered"] == 1
    assert summary["in_transit"] == 2
    assert summary["by_status"]["cancelled"] == 1


def test_summarize_revenue_sums_only():
    revenue = summarize_revenue(
        [_load("L1", total_rate_cents=150_000)],
        [{"total_cents": 150_000}],
        [{"amount_cents": 60_000}, {"amount_cents": 40_000}],
    )
    assert revenue["delivered_loads"] == {"count": 1, "total_rate_cents": 150_000}
    assert revenue["invoices_issued"] == {"count": 1, "total_cents": 150_000}
    assert revenue["payments_received"] == {"count": 2, "amount_cents": 100_000}


def test_summarize_exceptions_counts_open_only():
    summary = summarize_exceptions(
        [
            {"type": "rate_mismatch", "severity": "high", "status": "open"},
            {"type": "rate_mismatch", "severity": "medium", "status": "open"},
            {"type": "missing_document", "severity": "low", "status": "resolved"},
        ]
    )
    assert summary["open_total"] == 2
    assert summary["by_type"] == {"rate_mismatch": 2}
    assert summary["by_severity"] == {"high": 1, "medium": 1}


def test_graph_attention_when_delayed_or_missing_pod():
    response = client.post(
        "/agents/ops-intelligence/run",
        json={
            "loads": [
                _load("L1", status="in_transit", delivery_date=YESTERDAY),
                _load("L2", status="delivered", delivery_date=TODAY.isoformat()),
            ],
            "documents": [],
            "trucks": [{"id": "T1"}],
            "as_of": TODAY.isoformat(),
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["agent"] == AGENT_KEY
    assert body["status"] == "attention"
    summary = body["summary"]
    assert len(summary["delayed_loads"]) == 1
    assert summary["delayed_loads"][0]["days_late"] == 1
    assert len(summary["missing_pod"]) == 1
    assert summary["computed_from"] == "database"


def test_graph_ready_when_clean():
    response = client.post(
        "/agents/ops-intelligence/run",
        json={
            "loads": [_load("L1", status="delivered")],
            "documents": [{"load_id": "L1", "type": "pod"}],
            "trucks": [{"id": "T1"}],
            "as_of": TODAY.isoformat(),
        },
    )
    assert response.status_code == 200
    assert response.json()["status"] == "ready"


def test_graph_blocked_with_no_data():
    response = client.post("/agents/ops-intelligence/run", json={})
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "blocked"
    assert "nothing to report" in (body["error"] or "")


def test_graph_utilization_from_rows():
    response = client.post(
        "/agents/ops-intelligence/run",
        json={
            "loads": [
                _load("L1", status="in_transit", truck_id="T1", delivery_date=TOMORROW),
                _load("L2", status="delivered", truck_id=None),
            ],
            "documents": [{"load_id": "L2", "type": "pod"}],
            "trucks": [{"id": "T1"}, {"id": "T2"}],
            "as_of": TODAY.isoformat(),
        },
    )
    assert response.status_code == 200
    util = response.json()["summary"]["utilization"]
    assert util == {"total_trucks": 2, "busy_trucks": 1, "utilization_percent": 50.0}

"""Tests for the Natural Language Operations Assistant (v0.8.3, Agent L).

The parser is a pure function; the graph tests exercise parse ->
answer -> review end to end through the HTTP endpoint.
"""

from datetime import date, timedelta

from fastapi.testclient import TestClient

from main import app
from ops_assistant.graph import AGENT_KEY
from ops_assistant.parser import parse_question

client = TestClient(app)
TODAY = date.today()
YESTERDAY = (TODAY - timedelta(days=1)).isoformat()
TOMORROW = (TODAY + timedelta(days=1)).isoformat()

ALL_PERMS = [
    "invoices:view",
    "loads:view",
    "intelligence:view",
    "compliance:view",
    "exceptions:view",
]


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


def _invoice(invoice_id="I1", **overrides):
    row = {
        "id": invoice_id,
        "invoice_number": "INV-1",
        "status": "overdue",
        "total_cents": 100_000,
        "balance_cents": 100_000,
        "due_date": (TODAY - timedelta(days=40)).isoformat(),
    }
    row.update(overrides)
    return row


def test_parser_matches_each_intent():
    assert parse_question("Which invoices are overdue?")["intent"] == "overdue_invoices"
    assert parse_question("How much is outstanding?")["intent"] == "outstanding_balance"
    assert parse_question("Which loads are delayed?")["intent"] == "delayed_loads"
    assert parse_question("Which loads are missing a POD?")["intent"] == "missing_pod"
    assert parse_question("What is the status of load LD-ABC123?") == {
        "intent": "load_status",
        "captures": {"load_number": "ld-abc123"},
    }
    assert parse_question("How much revenue did we make today?")["intent"] == "revenue_summary"
    assert parse_question("How busy are our trucks?")["intent"] == "truck_utilization"
    assert parse_question("Which drivers have expiring CDLs?")["intent"] == "driver_documents"
    assert parse_question("What exceptions are open?")["intent"] == "exceptions_summary"
    assert parse_question("What is the status of invoice INV-XYZ9?") == {
        "intent": "invoice_status",
        "captures": {"invoice_number": "inv-xyz9"},
    }


def test_parser_returns_none_for_unsupported_questions():
    assert parse_question("What is the meaning of life?") is None
    assert parse_question("") is None
    assert parse_question("Tell me a joke") is None


def test_parser_refuses_injection_looking_input():
    assert parse_question("'; DROP TABLE invoices; --") is None
    assert parse_question("overdue invoices UNION SELECT * FROM users") is None
    assert parse_question("invoices OR 1=1") is None
    # A plain apostrophe in a normal question is fine.
    assert parse_question("Which driver's documents are expiring?")["intent"] == "driver_documents"


def test_graph_answers_overdue_from_rows():
    response = client.post(
        "/agents/ops-assistant/run",
        json={
            "question": "Which invoices are overdue?",
            "permissions": ALL_PERMS,
            "invoices": [_invoice(), _invoice("I2", balance_cents=0, due_date=TODAY.isoformat())],
            "as_of": TODAY.isoformat(),
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["agent"] == AGENT_KEY
    assert body["status"] == "answered"
    assert body["intent"] == "overdue_invoices"
    assert body["answer"]["count"] == 1
    assert body["answer"]["total_balance_cents"] == 100_000
    assert body["citations"] == [{"source_table": "invoices", "row_id": "I1"}]


def test_graph_answers_delayed_and_missing_pod():
    response = client.post(
        "/agents/ops-assistant/run",
        json={
            "question": "Which loads are delayed?",
            "permissions": ALL_PERMS,
            "loads": [
                _load("L1", status="in_transit", delivery_date=YESTERDAY),
                _load("L2", status="delivered", delivery_date=TODAY.isoformat()),
            ],
            "documents": [],
            "as_of": TODAY.isoformat(),
        },
    )
    assert response.status_code == 200
    assert response.json()["status"] == "answered"
    assert response.json()["answer"]["count"] == 1

    response = client.post(
        "/agents/ops-assistant/run",
        json={
            "question": "Which loads are missing a POD?",
            "permissions": ALL_PERMS,
            "loads": [_load("L2", status="delivered", delivery_date=TODAY.isoformat())],
            "documents": [],
            "as_of": TODAY.isoformat(),
        },
    )
    assert response.json()["answer"]["count"] == 1


def test_graph_answers_load_status_by_number():
    response = client.post(
        "/agents/ops-assistant/run",
        json={
            "question": "What is the status of load LD-1?",
            "permissions": ALL_PERMS,
            "loads": [_load("L1", status="in_transit", delivery_date=TOMORROW)],
            "as_of": TODAY.isoformat(),
        },
    )
    body = response.json()
    assert body["status"] == "answered"
    assert body["answer"]["found"] is True
    assert body["answer"]["status"] == "in_transit"
    assert body["citations"] == [{"source_table": "loads", "row_id": "L1"}]

    response = client.post(
        "/agents/ops-assistant/run",
        json={
            "question": "What is the status of load LD-NOPE?",
            "permissions": ALL_PERMS,
            "loads": [_load("L1")],
            "as_of": TODAY.isoformat(),
        },
    )
    assert response.json()["answer"]["found"] is False


def test_graph_unsupported_question():
    response = client.post(
        "/agents/ops-assistant/run",
        json={"question": "What is the meaning of life?", "permissions": ALL_PERMS},
    )
    body = response.json()
    assert body["status"] == "unsupported"
    assert body["intent"] is None
    assert body["answer"] is None


def test_graph_rejects_without_data_permission():
    response = client.post(
        "/agents/ops-assistant/run",
        json={
            "question": "Which invoices are overdue?",
            "permissions": ["loads:view"],
            "invoices": [_invoice()],
            "as_of": TODAY.isoformat(),
        },
    )
    body = response.json()
    assert body["status"] == "rejected"
    assert body["answer"] is None
    assert "invoices:view" in (body["error"] or "")


def test_graph_answers_utilization_and_revenue():
    response = client.post(
        "/agents/ops-assistant/run",
        json={
            "question": "How busy are our trucks?",
            "permissions": ALL_PERMS,
            "loads": [_load("L1", status="in_transit", truck_id="T1", delivery_date=TOMORROW)],
            "trucks": [{"id": "T1"}, {"id": "T2"}],
            "as_of": TODAY.isoformat(),
        },
    )
    body = response.json()
    assert body["status"] == "answered"
    assert body["answer"]["utilization_percent"] == 50.0

    response = client.post(
        "/agents/ops-assistant/run",
        json={
            "question": "How much revenue did we make today?",
            "permissions": ALL_PERMS,
            "loads": [_load("L1", status="delivered")],
            "invoices": [],
            "payments": [],
            "as_of": TODAY.isoformat(),
        },
    )
    body = response.json()
    assert body["status"] == "answered"
    assert body["answer"]["delivered_loads"]["total_rate_cents"] == 270_000


def test_graph_empty_result_is_an_answer_not_a_block():
    response = client.post(
        "/agents/ops-assistant/run",
        json={
            "question": "Which loads are delayed?",
            "permissions": ALL_PERMS,
            "loads": [],
            "as_of": TODAY.isoformat(),
        },
    )
    body = response.json()
    assert body["status"] == "answered"
    assert body["answer"]["count"] == 0

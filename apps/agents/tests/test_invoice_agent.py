"""Tests for the invoice agent graph (v0.6.3, Agent E).

The graph is deterministic: it builds the draft from the rate
confirmation, verifies the rate and the packet with the same pure
functions as the API, and always ends in awaiting_approval (a human
decides) or blocked (gaps or discrepancies) — never approved.
"""

from fastapi.testclient import TestClient

from invoice_agent.graph import run_invoice_agent
from main import app

RATE_CON = {
    "line_haul_cents": 245000,
    "fuel_surcharge_cents": 15000,
    "accessorial_cents": 10000,
    "total_rate_cents": 270000,
    "billing_email": "billing@acme-broker.example",
    "version": 1,
}

POD = {"id": "doc-pod", "type": "pod", "secondary_types": []}
BOL = {"id": "doc-bol", "type": "bol", "secondary_types": []}
SIGNED_BOL = {"id": "doc-bol", "type": "bol", "secondary_types": ["pod"]}


def test_clean_packet_is_awaiting_approval():
    result = run_invoice_agent(
        load_number="LD-1001",
        rate_con=RATE_CON,
        matched_documents=[POD, BOL],
        billing_target="ACME Freight Brokers LLC",
        thread_id="invoice-clean",
    )
    assert result["status"] == "awaiting_approval"
    assert result["draft"]["total_cents"] == 270000
    assert result["draft"]["line_haul_cents"] == 245000
    assert result["rate_comparison"]["status"] == "match"
    assert result["rate_discrepancies"] == []
    assert result["readiness"]["status"] == "ready"
    assert result["readiness_gaps"] == []


def test_rate_mismatch_blocks_with_discrepancies():
    result = run_invoice_agent(
        load_number="LD-1002",
        rate_con=RATE_CON,
        line_items=[
            {
                "description": "Line haul",
                "category": "line_haul",
                "amount_cents": 240000,
                "supporting_document_id": None,
            }
        ],
        matched_documents=[POD, BOL],
        billing_target="ACME Freight Brokers LLC",
        thread_id="invoice-mismatch",
    )
    assert result["status"] == "blocked"
    types = {d["type"] for d in result["rate_discrepancies"]}
    assert "line_haul_mismatch" in types
    assert "total_mismatch" in types
    gap_types = {g["type"] for g in result["readiness_gaps"]}
    assert "rate_unverified" in gap_types


def test_missing_pod_blocks_with_gap():
    result = run_invoice_agent(
        load_number="LD-1003",
        rate_con=RATE_CON,
        matched_documents=[BOL],
        billing_target="ACME Freight Brokers LLC",
        thread_id="invoice-no-pod",
    )
    assert result["status"] == "blocked"
    gap_types = {g["type"] for g in result["readiness_gaps"]}
    assert "missing_pod" in gap_types


def test_signed_bol_serves_as_pod():
    result = run_invoice_agent(
        load_number="LD-1004",
        rate_con=RATE_CON,
        matched_documents=[SIGNED_BOL],
        billing_target="ACME Freight Brokers LLC",
        thread_id="invoice-signed-bol",
    )
    assert result["status"] == "awaiting_approval"
    assert result["readiness"]["status"] == "ready"


def test_unverified_extra_charge_blocks_with_missing_receipt():
    result = run_invoice_agent(
        load_number="LD-1005",
        rate_con=RATE_CON,
        line_items=[
            {
                "description": "Line haul",
                "category": "line_haul",
                "amount_cents": 245000,
                "supporting_document_id": None,
            },
            {
                "description": "Fuel surcharge",
                "category": "fuel_surcharge",
                "amount_cents": 15000,
                "supporting_document_id": None,
            },
            {
                "description": "Lumper fee",
                "category": "other",
                "amount_cents": 25000,
                "supporting_document_id": None,
            },
        ],
        matched_documents=[POD, BOL],
        billing_target="ACME Freight Brokers LLC",
        thread_id="invoice-extra",
    )
    assert result["status"] == "blocked"
    gap_types = {g["type"] for g in result["readiness_gaps"]}
    assert "missing_receipt" in gap_types


def test_missing_rate_con_fields_fails_without_approving():
    result = run_invoice_agent(
        load_number="LD-1006",
        rate_con={},
        matched_documents=[POD, BOL],
        billing_target="ACME Freight Brokers LLC",
        thread_id="invoice-bad-rate",
    )
    assert result["status"] == "failed"
    assert result["error"]


def test_run_endpoint_returns_the_graph_outcome():
    client = TestClient(app)
    response = client.post(
        "/agents/invoice/run",
        json={
            "load_number": "LD-1007",
            "rate_con": RATE_CON,
            "matched_documents": [POD, BOL],
            "billing_target": "ACME Freight Brokers LLC",
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["agent"] == "invoice_automation"
    assert body["status"] == "awaiting_approval"
    assert body["draft"]["total_cents"] == 270000


def test_run_endpoint_rejects_empty_load_number():
    client = TestClient(app)
    response = client.post(
        "/agents/invoice/run",
        json={"load_number": "", "rate_con": RATE_CON},
    )
    assert response.status_code == 422

"""Document matcher tests (v0.5.3).

Pure-function tests for the Python mirror of the TypeScript matching
service. Fixture texts come from the same documents-expected.json set
as the API tests; no database or LLM call is involved.
"""

import json
import os

from document_agent.extractors import extract_document_fields
from document_agent.matcher import (
    check_invoice_amount,
    detect_missing_page,
    find_duplicate_documents,
    match_by_load_number,
    paperwork_checklist,
    required_document_types,
)

FIXTURES_DIR = os.path.join(os.path.dirname(__file__), "fixtures")


def fixture_text(name: str) -> str:
    with open(os.path.join(FIXTURES_DIR, f"{name}.txt"), encoding="utf-8") as f:
        return f.read()


def expected() -> dict:
    with open(os.path.join(FIXTURES_DIR, "documents-expected.json"), encoding="utf-8") as f:
        return json.load(f)


def test_required_document_types_by_status():
    assert required_document_types("draft") == []
    assert required_document_types("approved") == ["rate_confirmation"]
    assert required_document_types("picked_up") == ["rate_confirmation", "bol"]
    assert required_document_types("delivered") == ["rate_confirmation", "bol", "pod"]
    assert required_document_types("invoiced") == ["rate_confirmation", "bol", "pod", "invoice"]
    assert required_document_types("cancelled") == []


def test_match_by_load_number_matches_exact():
    docs = [
        {"id": "doc-1", "fields": {"load_number": "RC-12345"}},
        {"id": "doc-2", "fields": {"load_number": "RC-99999"}},
        {"id": "doc-3", "fields": {"load_number": None}},
    ]
    loads = [{"id": "load-1", "load_number": "RC-12345"}]
    result = match_by_load_number(docs, loads)
    assert result["matches"] == {"doc-1": "load-1", "doc-2": None, "doc-3": None}
    assert len(result["discrepancies"]) == 1
    assert result["discrepancies"][0]["type"] == "wrong_load"
    assert result["discrepancies"][0]["details"]["load_number"] == "RC-99999"


def test_match_by_load_number_ambiguous():
    docs = [{"id": "doc-1", "fields": {"load_number": "RC-77777"}}]
    loads = [
        {"id": "load-1", "load_number": "RC-77777"},
        {"id": "load-2", "load_number": "RC-77777"},
    ]
    result = match_by_load_number(docs, loads)
    assert result["matches"] == {"doc-1": None}
    assert result["discrepancies"][0]["type"] == "ambiguous_load_number"
    assert result["discrepancies"][0]["details"]["candidate_load_ids"] == ["load-1", "load-2"]


def test_paperwork_signed_bol_satisfies_pod():
    docs = [
        {"id": "bol-1", "type": "bol", "secondary_types": ["pod"]},
    ]
    items = paperwork_checklist("delivered", docs)
    by_type = {i["type"]: i for i in items}
    assert by_type["pod"]["required"] is True
    assert by_type["pod"]["satisfied"] is True
    assert by_type["pod"]["document_ids"] == ["bol-1"]
    assert by_type["bol"]["satisfied"] is True
    assert by_type["invoice"]["required"] is False


def test_paperwork_missing_pod_when_no_pod_or_signed_bol():
    docs = [{"id": "bol-1", "type": "bol", "secondary_types": []}]
    items = paperwork_checklist("delivered", docs)
    by_type = {i["type"]: i for i in items}
    assert by_type["pod"]["satisfied"] is False
    assert by_type["pod"]["document_ids"] == []


def test_find_duplicate_documents():
    docs = [
        {"id": "a", "type": "bol", "load_id": "L1", "fields": {"bol_number": "BOL-1"}},
        {"id": "b", "type": "bol", "load_id": "L1", "fields": {"bol_number": "BOL-1"}},
        {"id": "c", "type": "bol", "load_id": "L1", "fields": {"bol_number": "BOL-2"}},
        {"id": "d", "type": "bol", "load_id": "L2", "fields": {"bol_number": "BOL-1"}},
        {"id": "e", "type": "scale_ticket", "load_id": "L1", "fields": {"ticket_number": None}},
    ]
    duplicates = find_duplicate_documents(docs)
    assert len(duplicates) == 1
    assert duplicates[0]["document_id"] == "b"
    assert duplicates[0]["details"]["duplicate_of_document_id"] == "a"
    # Same BOL number on another load is not a duplicate; a ticket with
    # no number cannot be proven one either.


def test_detect_missing_page():
    assert detect_missing_page(fixture_text("bol-partial"), 1) == {
        "declared_pages": 2,
        "actual_pages": 1,
    }
    assert detect_missing_page(fixture_text("bol-multipage"), 2) is None
    assert detect_missing_page(fixture_text("bol-1"), 1) is None


def test_check_invoice_amount():
    assert check_invoice_amount(260000, 260000) is None
    assert check_invoice_amount(None, 260000) is None
    assert check_invoice_amount(260000, None) is None
    mismatch = check_invoice_amount(270000, 260000)
    assert mismatch is not None
    assert mismatch["type"] == "amount_mismatch"
    assert mismatch["severity"] == "warning"


def test_end_to_end_fixture_matching():
    """Extract the BOL and invoice fixtures, match them to a load list,
    and check the paperwork for the delivered load."""
    exp = expected()
    bol = extract_document_fields("bol", fixture_text("bol-1"))
    invoice = extract_document_fields("invoice", fixture_text("invoice-1"))
    docs = [
        {"id": "bol-1", "fields": bol["fields"]},
        {"id": "invoice-1", "fields": invoice["fields"]},
    ]
    loads = [{"id": "load-1", "load_number": "RC-12345", "total_rate_cents": 260000}]
    result = match_by_load_number(docs, loads)
    assert result["matches"] == {"bol-1": "load-1", "invoice-1": "load-1"}
    assert result["discrepancies"] == []
    assert exp["bol-1"]["type"] == "bol"
    checklist = paperwork_checklist(
        "delivered",
        [
            {"id": "bol-1", "type": "bol", "secondary_types": []},
            {"id": "invoice-1", "type": "invoice", "secondary_types": []},
        ],
    )
    by_type = {i["type"]: i for i in checklist}
    assert by_type["bol"]["satisfied"] is True
    assert by_type["pod"]["satisfied"] is False

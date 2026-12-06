"""Tests for the compliance monitoring agent graph (v0.8.1, Agent J).

The graph is deterministic: evaluation is the same pure functions as
the API service, tasks are prepared from the flags, and every run ends
in awaiting_approval (flags for a human), monitoring (clean), or
blocked (nothing to evaluate) — never a compliance verdict, never a
driver cleared for dispatch, never a status change.
"""

from datetime import date, timedelta

from fastapi.testclient import TestClient

from compliance_agent.graph import run_compliance
from compliance_agent.rules import build_flags, classify_expiry, dqf_checklist
from main import app

TODAY = date.today()


def _iso(days_from_now: int) -> str:
    return (TODAY + timedelta(days=days_from_now)).isoformat()


def _driver(driver_id: str, **overrides: object) -> dict:
    row = {
        "id": driver_id,
        "first_name": "Ada",
        "last_name": "Driver",
        "cdl_number": "CDL-12345",
        "cdl_expiry": _iso(365),
        "medical_cert_expiry": _iso(365),
    }
    row.update(overrides)
    return row


def _truck(truck_id: str, unit: str = "101") -> dict:
    return {"id": truck_id, "unit_number": unit}


def test_expiry_boundaries():
    assert classify_expiry(_iso(-1), TODAY)["state"] == "expired"
    assert classify_expiry(_iso(0), TODAY)["state"] == "expiring_soon"
    assert classify_expiry(_iso(30), TODAY)["state"] == "expiring_soon"
    assert classify_expiry(_iso(31), TODAY)["state"] == "valid"
    assert classify_expiry(None, TODAY)["state"] == "missing"
    assert classify_expiry("not-a-date", TODAY)["state"] == "missing"


def test_expired_cdl_and_expiring_medical_are_flagged():
    flags = build_flags(
        [_driver("d1", cdl_expiry=_iso(-5), medical_cert_expiry=_iso(10))],
        [],
        [],
        [],
        TODAY,
    )
    by_kind = {f["kind"]: f for f in flags}
    assert by_kind["cdl"]["state"] == "expired"
    assert by_kind["cdl"]["days_until_expiry"] == -5
    assert by_kind["medical_certificate"]["state"] == "expiring_soon"
    assert by_kind["medical_certificate"]["source"] == "drivers.medical_cert_expiry"


def test_missing_cdl_number_is_a_flag_not_a_pass():
    flags = build_flags([_driver("d1", cdl_number=None, cdl_expiry=None)], [], [], [], TODAY)
    assert len([f for f in flags if f["kind"] == "cdl"]) == 1
    assert flags[0]["state"] == "missing"
    assert "CDL number" in flags[0]["rule"]


def test_truck_with_no_documents_gets_three_missing_flags():
    flags = build_flags([], [_truck("t1")], [], [], TODAY)
    kinds = sorted(f["kind"] for f in flags)
    assert kinds == ["annual_inspection", "vehicle_insurance", "vehicle_registration"]
    assert all(f["state"] == "missing" for f in flags)
    assert all(f["source"] == "compliance_documents:absent" for f in flags)


def test_recorded_vehicle_documents_are_classified_not_assumed():
    docs = [
        {"id": "doc-1", "truck_id": "t1", "kind": "vehicle_registration", "expiry_date": _iso(300)},
        {"id": "doc-2", "truck_id": "t1", "kind": "vehicle_insurance", "expiry_date": _iso(-2)},
        {"id": "doc-3", "truck_id": "t1", "kind": "annual_inspection", "expiry_date": _iso(20)},
    ]
    flags = build_flags([], [_truck("t1")], [], docs, TODAY)
    by_kind = {f["kind"]: f for f in flags}
    assert "vehicle_registration" not in by_kind
    assert by_kind["vehicle_insurance"]["state"] == "expired"
    assert by_kind["annual_inspection"]["state"] == "expiring_soon"


def test_dqf_checklist_is_a_checklist_not_a_verdict():
    items = dqf_checklist(
        _driver("d1", cdl_expiry=_iso(10), medical_cert_expiry=_iso(-3)), [], TODAY
    )
    by_item = {i["item"]: i for i in items}
    assert by_item["CDL on file"]["state"] == "expiring_soon"
    assert by_item["Medical certificate"]["state"] == "expired"
    assert "verdict" not in str(items)
    assert "compliant" not in str(items)


def test_clean_fleet_is_monitoring():
    docs = [
        {"id": "doc-1", "truck_id": "t1", "kind": "vehicle_registration", "expiry_date": _iso(300)},
        {"id": "doc-2", "truck_id": "t1", "kind": "vehicle_insurance", "expiry_date": _iso(300)},
        {"id": "doc-3", "truck_id": "t1", "kind": "annual_inspection", "expiry_date": _iso(300)},
        {
            "id": "doc-4",
            "trailer_id": "tr-1",
            "kind": "annual_inspection",
            "expiry_date": _iso(300),
        },
    ]
    result = run_compliance(
        drivers=[_driver("d1")],
        trucks=[_truck("t1")],
        trailers=[{"id": "tr-1", "unit_number": "T-1"}],
        documents=docs,
        as_of=TODAY.isoformat(),
        thread_id="cmp-clean",
    )
    assert result["status"] == "monitoring"
    assert result["flags"] == []
    assert result["tasks"] == []


def test_flags_produce_tasks_awaiting_approval():
    result = run_compliance(
        drivers=[_driver("d1", cdl_expiry=_iso(-5))],
        trucks=[],
        trailers=[],
        documents=[],
        as_of=TODAY.isoformat(),
        thread_id="cmp-flags",
    )
    assert result["status"] == "awaiting_approval"
    assert len(result["tasks"]) == 1
    assert result["tasks"][0]["kind"] == "cdl_renewal"
    assert result["tasks"][0]["due_date"] == _iso(-5)
    assert result["tasks"][0]["flag_state"] == "expired"


def test_no_subjects_is_blocked():
    result = run_compliance(
        drivers=[],
        trucks=[],
        trailers=[],
        documents=[],
        as_of=TODAY.isoformat(),
        thread_id="cmp-empty",
    )
    assert result["status"] == "blocked"


def test_endpoint_runs_the_graph():
    client = TestClient(app)
    res = client.post(
        "/agents/compliance/run",
        json={
            "drivers": [_driver("d1", cdl_expiry=_iso(-5))],
            "trucks": [],
            "trailers": [],
            "documents": [],
            "as_of": TODAY.isoformat(),
        },
    )
    assert res.status_code == 200
    assert res.json()["agent"] == "compliance_monitoring"
    assert res.json()["version"] == "0.8.1"
    assert res.json()["status"] == "awaiting_approval"
    assert len(res.json()["flags"]) == 1

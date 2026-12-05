"""Tests for the dispatch agent graph (v0.7.2, Agent G).

The graph is deterministic: availability, equipment compatibility and
schedule conflicts are the same pure functions as the API service, and
every run ends in awaiting_approval (a recommendation for a human) or
blocked (nothing available, or the load is not ready) — never a
dispatch.
"""

from fastapi.testclient import TestClient

from dispatch_agent.graph import run_dispatch_agent
from dispatch_agent.recommend import (
    driver_available,
    equipment_compatible,
    recommend,
    windows_overlap,
)
from main import app

LOAD = {
    "id": "load-1",
    "load_number": "LD-3001",
    "status": "approved",
    "equipment_type": "dry van",
    "pickup_date": "2026-12-10T08:00:00Z",
    "delivery_date": "2026-12-11T17:00:00Z",
}

DRIVER = {
    "id": "drv-1",
    "first_name": "Ada",
    "last_name": "Driver",
    "status": "active",
    "cdl_expiry": "2027-01-01",
    "medical_cert_expiry": "2027-01-01",
}

TRUCK = {"id": "trk-1", "unit_number": "101", "status": "active"}

TRAILER = {"id": "trl-1", "unit_number": "T-1", "trailer_type": "dry van", "status": "active"}


def test_available_combination_is_recommended():
    result = run_dispatch_agent(
        load=LOAD, drivers=[DRIVER], trucks=[TRUCK], trailers=[TRAILER], thread_id="dispatch-clean"
    )
    assert result["status"] == "awaiting_approval"
    recs = result["result"]["recommendations"]
    assert len(recs) == 1
    assert recs[0]["driver_id"] == "drv-1"
    assert recs[0]["truck_id"] == "trk-1"
    assert recs[0]["trailer_id"] == "trl-1"
    assert recs[0]["score"] == 100
    assert result["instructions"] is not None
    assert "LD-3001" in result["instructions"]
    assert "Ada Driver" in result["instructions"]


def test_expired_cdl_excludes_driver_with_reason():
    driver = {**DRIVER, "cdl_expiry": "2020-01-01"}
    result = run_dispatch_agent(
        load=LOAD, drivers=[driver], trucks=[TRUCK], trailers=[TRAILER], thread_id="dispatch-cdl"
    )
    assert result["status"] == "blocked"
    assert result["error"] == "no available driver/truck combination"
    excluded = result["result"]["excluded"]
    assert any(e["kind"] == "driver" for e in excluded)
    reasons = [e for e in excluded if e["kind"] == "driver"][0]["reasons"]
    assert any(r["code"] == "cdl_expired" for r in reasons)


def test_schedule_conflict_excludes_driver():
    live = {
        "id": "load-live",
        "driver_id": "drv-1",
        "truck_id": "trk-9",
        "pickup_date": "2026-12-10T09:00:00Z",
        "delivery_date": "2026-12-10T18:00:00Z",
    }
    reasons = driver_available(DRIVER, [live], LOAD["pickup_date"], LOAD["delivery_date"])
    assert any(r["code"] == "schedule_conflict" for r in reasons)
    result = run_dispatch_agent(
        load=LOAD,
        drivers=[DRIVER],
        trucks=[TRUCK],
        trailers=[TRAILER],
        live_loads=[live],
        thread_id="dispatch-conflict",
    )
    assert result["status"] == "blocked"


def test_non_overlapping_live_load_only_costs_score():
    live = {
        "id": "load-live",
        "driver_id": "drv-1",
        "truck_id": "trk-1",
        "pickup_date": "2026-12-05T09:00:00Z",
        "delivery_date": "2026-12-05T18:00:00Z",
    }
    result = run_dispatch_agent(
        load=LOAD,
        drivers=[DRIVER],
        trucks=[TRUCK],
        trailers=[TRAILER],
        live_loads=[live],
        thread_id="dispatch-workload",
    )
    assert result["status"] == "awaiting_approval"
    rec = result["result"]["recommendations"][0]
    assert rec["score"] == 80  # 100 - 10 driver workload - 10 truck workload
    assert any(r["code"] == "existing_workload" for r in rec["reasons"])


def test_equipment_mismatch_excludes_combination():
    reefer = {**TRAILER, "id": "trl-2", "unit_number": "T-2", "trailer_type": "reefer"}
    result = recommend(
        load=LOAD, drivers=[DRIVER], trucks=[TRUCK], trailers=[reefer], live_loads=[]
    )
    assert result["recommendations"][0]["trailer_id"] is None
    assert any(
        e["kind"] == "combination" and any(r["code"] == "equipment_mismatch" for r in e["reasons"])
        for e in result["excluded"]
    )


def test_equipment_compatibility_rules():
    assert equipment_compatible("dry van", "van") is True
    assert equipment_compatible("dry van", "reefer") is False
    assert equipment_compatible("reefer", "reefer") is True
    assert equipment_compatible(None, "reefer") is True
    assert equipment_compatible("dry van", None) is True
    assert equipment_compatible("other", "flatbed") is True


def test_window_overlap_rules():
    assert (
        windows_overlap(
            "2026-12-10T08:00:00Z",
            "2026-12-11T17:00:00Z",
            "2026-12-10T09:00:00Z",
            "2026-12-10T18:00:00Z",
        )
        is True
    )
    assert (
        windows_overlap(
            "2026-12-10T08:00:00Z",
            "2026-12-11T17:00:00Z",
            "2026-12-12T09:00:00Z",
            "2026-12-12T18:00:00Z",
        )
        is False
    )
    assert windows_overlap(None, None, "2026-12-10T09:00:00Z", "2026-12-10T18:00:00Z") is False


def test_draft_load_is_blocked():
    result = run_dispatch_agent(
        load={**LOAD, "status": "draft"},
        drivers=[DRIVER],
        trucks=[TRUCK],
        trailers=[TRAILER],
        thread_id="dispatch-draft",
    )
    assert result["status"] == "blocked"
    assert "not approved" in (result["error"] or "")


def test_no_drivers_is_blocked():
    result = run_dispatch_agent(
        load=LOAD, drivers=[], trucks=[TRUCK], trailers=[TRAILER], thread_id="dispatch-nodriver"
    )
    assert result["status"] == "blocked"


def test_http_endpoint_runs_the_graph():
    client = TestClient(app)
    res = client.post(
        "/agents/dispatch/run",
        json={"load": LOAD, "drivers": [DRIVER], "trucks": [TRUCK], "trailers": [TRAILER]},
    )
    assert res.status_code == 200
    assert res.json()["status"] == "awaiting_approval"
    assert res.json()["agent"] == "dispatch_coordination"
    assert len(res.json()["result"]["recommendations"]) == 1

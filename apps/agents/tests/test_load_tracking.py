"""Tests for the load-tracking agent graph (v0.7.1, Agent F).

The graph is deterministic: monitoring reads the latest position
timestamp, detection is the same pure functions as the API service,
and every run ends in awaiting_approval (alerts for a human),
monitoring (clean), or blocked (no data) — never an automatic load
change, dispatch, or message.
"""

from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from load_tracking.detection import (
    detect_all,
    detect_delay,
    detect_missing_checkin,
    eta_is_usable,
)
from load_tracking.graph import run_load_tracking
from main import app

NOW = datetime.now(timezone.utc)


def _iso(minutes_ago: int) -> str:
    return (NOW - timedelta(minutes=minutes_ago)).isoformat()


def test_fresh_position_in_transit_is_monitoring():
    result = run_load_tracking(
        load_number="LD-2001",
        load_status="in_transit",
        vehicle_external_id="veh-1",
        last_position_at=_iso(5),
        thread_id="tracking-fresh",
    )
    assert result["status"] == "monitoring"
    assert result["alerts"] == []
    assert result["minutes_since_last_position"] in (4, 5, 6)


def test_missing_checkin_after_60_minutes_needs_review():
    result = run_load_tracking(
        load_number="LD-2002",
        load_status="in_transit",
        vehicle_external_id="veh-1",
        last_position_at=_iso(90),
        thread_id="tracking-missing",
    )
    assert result["status"] == "awaiting_approval"
    types = [a["type"] for a in result["alerts"]]
    assert "missing_checkin" in types
    alert = [a for a in result["alerts"] if a["type"] == "missing_checkin"][0]
    assert alert["severity"] == "warning"
    assert "90 minutes" in alert["message"]


def test_no_vehicle_linked_is_blocked():
    result = run_load_tracking(
        load_number="LD-2003",
        load_status="in_transit",
        vehicle_external_id=None,
        thread_id="tracking-unlinked",
    )
    assert result["status"] == "blocked"
    assert result["error"] == "no vehicle linked to this load"


def test_no_position_at_all_is_blocked_with_no_data_alert():
    alerts = detect_all(
        load_number="LD-2004",
        load_status="in_transit",
        vehicle_external_id="veh-1",
        last_position_at=None,
        eta_at=None,
        eta_source="none",
        now=NOW,
    )
    types = [a["type"] for a in alerts]
    assert "no_data" in types
    assert "missing_checkin" in types


def test_delay_fires_only_on_usable_eta():
    # Manual ETA 90 minutes ago: usable, 90 minutes past the ETA (grace 30).
    alert = detect_delay(
        eta_at=_iso(90),
        eta_source="manual",
        last_position_at=_iso(5),
        load_status="in_transit",
        load_number="LD-2005",
        now=NOW,
    )
    assert alert is not None
    assert alert["type"] == "delay"
    assert "90 minutes past" in alert["message"]

    # Provider ETA with a stale position: never a delay, only eta_stale.
    usable, stale = eta_is_usable(_iso(90), "provider", _iso(120), NOW)
    assert usable is False
    assert stale is True
    assert (
        detect_delay(
            eta_at=_iso(90),
            eta_source="provider",
            last_position_at=_iso(120),
            load_status="in_transit",
            load_number="LD-2005",
            now=NOW,
        )
        is None
    )


def test_eta_within_grace_is_not_a_delay():
    assert (
        detect_delay(
            eta_at=_iso(10),
            eta_source="manual",
            last_position_at=_iso(5),
            load_status="in_transit",
            load_number="LD-2006",
            now=NOW,
        )
        is None
    )


def test_no_eta_means_no_delay_and_no_stale():
    usable, stale = eta_is_usable(None, "none", _iso(5), NOW)
    assert (usable, stale) == (False, False)
    assert (
        detect_delay(
            eta_at=None,
            eta_source="none",
            last_position_at=_iso(5),
            load_status="in_transit",
            load_number="LD-2007",
            now=NOW,
        )
        is None
    )


def test_delivered_load_raises_no_alerts():
    alerts = detect_all(
        load_number="LD-2008",
        load_status="delivered",
        vehicle_external_id="veh-1",
        last_position_at=_iso(500),
        eta_at=_iso(400),
        eta_source="manual",
        now=NOW,
    )
    assert alerts == []


def test_draft_load_is_not_monitored():
    assert detect_missing_checkin("draft", 500, "LD-2009", "veh-1") is None


def test_http_endpoint_runs_the_graph():
    client = TestClient(app)
    res = client.post(
        "/agents/load-tracking/run",
        json={
            "load_number": "LD-2010",
            "load_status": "in_transit",
            "vehicle_external_id": "veh-1",
            "last_position_at": _iso(90),
        },
    )
    assert res.status_code == 200
    assert res.json()["status"] == "awaiting_approval"
    assert res.json()["agent"] == "load_tracking"
    assert any(a["type"] == "missing_checkin" for a in res.json()["alerts"])

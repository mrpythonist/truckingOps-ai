"""Document collection tests (v0.5.4).

Pure-function tests for the Python mirror of the TypeScript collection
service. No database or mail provider is involved; the tests assert
assignees, drafts, due windows, and counts only.
"""

from datetime import datetime, timezone

from document_agent.collection import (
    collection_summary,
    draft_message,
    resolve_assignee,
    tasks_for_missing_paperwork,
)

LOAD = {
    "id": "load-1",
    "load_number": "RC-12345",
    "status": "delivered",
    "driver_id": "driver-1",
    "driver_name": "Sam Reyes",
    "broker_id": "broker-1",
    "broker_name": "Meridian Freight LLC",
}


def test_assignees_go_to_driver_broker_or_office():
    assert resolve_assignee(LOAD, "pod") == {
        "type": "driver",
        "id": "driver-1",
        "label": "Sam Reyes",
    }
    assert resolve_assignee(LOAD, "bol")["type"] == "driver"
    assert resolve_assignee(LOAD, "rate_confirmation") == {
        "type": "broker",
        "id": "broker-1",
        "label": "Meridian Freight LLC",
    }
    assert resolve_assignee(LOAD, "invoice") == {"type": "office", "id": None, "label": "Office"}
    bare = {**LOAD, "driver_id": None, "broker_id": None}
    assert resolve_assignee(bare, "pod")["type"] == "office"
    assert resolve_assignee(bare, "rate_confirmation")["type"] == "office"


def test_drafts_are_plain_human_messages():
    pod = draft_message("pod", "RC-12345", "driver", "Sam Reyes", "Acme Carrier", "delivered")
    assert "RC-12345" in pod
    assert "proof of delivery" in pod
    assert "Sam" in pod
    broker = draft_message(
        "rate_confirmation",
        "RC-12345",
        "broker",
        "Meridian Freight LLC",
        "Acme Carrier",
        "delivered",
    )
    assert "rate confirmation" in broker
    office = draft_message("pod", "RC-12345", "office", "Office", "Acme Carrier", "delivered")
    assert "No driver is assigned" in office
    invoice = draft_message("invoice", "RC-12345", "office", "Office", "Acme Carrier", "invoiced")
    assert "Prepare the invoice" in invoice


def test_tasks_for_missing_paperwork():
    now = datetime(2026, 12, 4, 12, 0, tzinfo=timezone.utc)
    tasks = tasks_for_missing_paperwork(
        LOAD, ["rate_confirmation", "bol", "pod"], "Acme Carrier", now=now
    )
    assert len(tasks) == 3
    assert [t["document_type"] for t in tasks] == ["rate_confirmation", "bol", "pod"]
    assert all(t["status"] == "open" for t in tasks)
    assert all(t["message_status"] == "draft" for t in tasks)
    assert all(t["due_at"] == "2026-12-06T12:00:00+00:00" for t in tasks)
    assert tasks[0]["assignee_type"] == "broker"
    assert tasks[1]["assignee_type"] == "driver"


def test_collection_summary_counts():
    tasks = [
        {"status": "open"},
        {"status": "in_progress"},
        {"status": "waiting"},
        {"status": "completed"},
        {"status": "cancelled"},
    ]
    assert collection_summary(tasks) == {"total": 5, "open": 3, "completed": 1}
    assert collection_summary([]) == {"total": 0, "open": 0, "completed": 0}

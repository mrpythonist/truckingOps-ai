"""Tests for the agent coordination rules (v0.8.4).

Pure functions mirroring the API coordination service: dedupe keys,
handoff validation and transitions, task transitions, exception
routing, and optimistic-concurrency version checks.
"""

from coordination.rules import (
    build_dedupe_key,
    can_transition_handoff,
    can_transition_task,
    is_stale_version,
    resolve_route,
    validate_handoff,
)


def test_dedupe_key_is_stable_and_specific():
    key = build_dedupe_key("payment_followup", "invoice", "inv-1", "send-reminder")
    assert key == "payment_followup:invoice:inv-1:send-reminder"
    # Same inputs, same key — two agents racing produce one task.
    assert build_dedupe_key("payment_followup", "invoice", "inv-1", "send-reminder") == key
    # A different action is different work.
    assert build_dedupe_key("payment_followup", "invoice", "inv-1", "escalate") != key
    # A different agent is different work.
    assert build_dedupe_key("compliance_monitoring", "invoice", "inv-1", "send-reminder") != key


def test_validate_handoff():
    assert validate_handoff("load_intake", "document_agent", "load") is None
    assert validate_handoff("load_intake", "load_intake", "load") is not None
    assert validate_handoff("not_an_agent", "document_agent", "load") is not None
    assert validate_handoff("load_intake", "document_agent", "spaceship") is not None


def test_handoff_transitions():
    assert can_transition_handoff("pending", "accepted") is True
    assert can_transition_handoff("pending", "completed") is False
    assert can_transition_handoff("accepted", "completed") is True
    assert can_transition_handoff("accepted", "pending") is False
    assert can_transition_handoff("completed", "failed") is False
    assert can_transition_handoff("failed", "accepted") is False


def test_task_transitions():
    assert (
        can_transition_task("pending", "claimed") is False
    )  # claiming is atomic, not a transition
    assert can_transition_task("claimed", "completed") is True
    assert can_transition_task("claimed", "failed") is True
    assert can_transition_task("completed", "failed") is False
    assert can_transition_task("failed", "completed") is False


def test_resolve_route_exact_then_default_then_none():
    routes = [
        {"exception_type": "rate_mismatch", "role_id": "role-1", "is_default": False},
        {"exception_type": "default", "role_id": "role-2", "is_default": True},
    ]
    assert resolve_route(routes, "rate_mismatch")["role_id"] == "role-1"
    assert resolve_route(routes, "missing_document")["role_id"] == "role-2"
    assert resolve_route([], "rate_mismatch") is None
    assert resolve_route(None, "rate_mismatch") is None


def test_stale_version_detection():
    assert is_stale_version(3, 3) is False
    assert is_stale_version(3, 2) is True
    assert is_stale_version(1, 2) is True

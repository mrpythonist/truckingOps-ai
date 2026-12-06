"""Agent coordination rules (v0.8.4).

Pure-function mirror of `apps/api/src/services/coordinationService.ts`.
Same constants, same rules:

- Dedupe keys are built from agent + subject + action, so two agents
  racing to create the same work produce the same key and end up with
  one task, not two.
- A handoff is valid only between two different known agents, for a
  known subject type. The lifecycle is pending -> accepted ->
  completed, or failed at any point before completion; completed and
  failed are terminal.
- Exception routing: an exact type route wins, then the default
  route, then nothing. "Nothing" is a real answer — the exception
  stays open and unassigned, which is honest, not a silent default.
- Shared state uses optimistic concurrency: a writer passes the
  version it read; a stale version is a conflict, never a silent
  overwrite.
"""

from __future__ import annotations

AGENT_KEYS = (
    "load_intake",
    "document_agent",
    "invoice_automation",
    "load_tracking",
    "dispatch_coordination",
    "broker_communication",
    "payment_followup",
    "compliance_monitoring",
    "ops_intelligence",
    "ops_assistant",
)

SUBJECT_TYPES = ("load", "invoice", "driver", "truck", "trailer", "broker")

HANDOFF_TRANSITIONS = {
    "pending": ("accepted", "failed"),
    "accepted": ("completed", "failed"),
    "completed": (),
    "failed": (),
}

TASK_TRANSITIONS = {
    "pending": (),
    "claimed": ("completed", "failed"),
    "completed": (),
    "failed": (),
}


def build_dedupe_key(agent: str, subject_type: str, subject_id: str, action: str) -> str:
    """One dedupe key per agent + subject + action, stable across runs."""
    return f"{agent}:{subject_type}:{subject_id}:{action}"


def validate_handoff(from_agent: str, to_agent: str, subject_type: str) -> str | None:
    """Return an error message when the handoff is invalid, else None."""
    if from_agent not in AGENT_KEYS:
        return f"Unknown agent: {from_agent}"
    if to_agent not in AGENT_KEYS:
        return f"Unknown agent: {to_agent}"
    if from_agent == to_agent:
        return "A handoff must go to a different agent"
    if subject_type not in SUBJECT_TYPES:
        return f"Unknown subject type: {subject_type}"
    return None


def can_transition_handoff(from_status: str, to_status: str) -> bool:
    return to_status in HANDOFF_TRANSITIONS.get(from_status, ())


def can_transition_task(from_status: str, to_status: str) -> bool:
    return to_status in TASK_TRANSITIONS.get(from_status, ())


def resolve_route(routes: list[dict] | None, exception_type: str) -> dict | None:
    """Exact type first, then the default route, then None."""
    for route in routes or []:
        if route.get("exception_type") == exception_type:
            return route
    for route in routes or []:
        if route.get("is_default"):
            return route
    return None


def is_stale_version(current_version: int, expected_version: int) -> bool:
    """True when the writer's version is behind the stored version."""
    return current_version != expected_version

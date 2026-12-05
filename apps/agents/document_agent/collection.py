"""Document collection (v0.5.4).

Pure-function mirror of the TypeScript collection service
(apps/api/src/services/documentCollection.ts). No database access:
the caller passes plain dicts. Same assignee rules, same message
drafts, same 48-hour due window.

The same honest limit applies: no mail provider is wired, so messages
are drafts until a human approves them, and nothing is ever sent by
the system.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

TYPE_LABELS = {
    "rate_confirmation": "rate confirmation",
    "bol": "bill of lading",
    "pod": "proof of delivery",
    "invoice": "invoice",
}

OPEN_STATUSES = ("open", "in_progress", "waiting")


def draft_message(
    document_type: str,
    load_number: str | None,
    assignee_type: str,
    assignee_label: str,
    org_name: str,
    load_status: str,
) -> str:
    """The prepared follow-up message for a missing document."""
    load_ref = f"load {load_number}" if load_number else "this load"
    first_name = (assignee_label or "there").split(" ")[0]
    if document_type == "pod":
        if assignee_type == "driver":
            return (
                f"Hi {first_name}, we're still missing the signed proof of delivery "
                f"for {load_ref}. Could you send a photo of the signed POD, or upload "
                f"it in the driver app, when you get a chance? Thanks, {org_name} dispatch."
            )
        return (
            f"Follow up with the driver for the signed proof of delivery for {load_ref}. "
            "No driver is assigned to this load."
        )
    if document_type == "bol":
        if assignee_type == "driver":
            return (
                f"Hi {first_name}, we're missing the bill of lading for {load_ref}. "
                f"Could you send a photo of it when you get a chance? Thanks, {org_name} dispatch."
            )
        return (
            f"Follow up with the driver for the bill of lading for {load_ref}. "
            "No driver is assigned to this load."
        )
    if document_type == "rate_confirmation":
        if assignee_type == "broker":
            return (
                f"Hi {first_name}, could you resend the rate confirmation for {load_ref}? "
                f"We don't have it on file yet. Thanks, {org_name}."
            )
        return (
            f"Follow up with the broker for the rate confirmation for {load_ref}. "
            "No broker is assigned to this load."
        )
    if document_type == "invoice":
        return (
            f"Prepare the invoice for {load_ref}. The load is {load_status} "
            "and the invoice is required before billing."
        )
    label = TYPE_LABELS.get(document_type, document_type)
    return f"Follow up on the missing {label} for {load_ref}."


def resolve_assignee(load: dict[str, Any], document_type: str) -> dict[str, Any]:
    """Who the task goes to: POD/BOL to the driver, rate confirmations
    to the broker, invoices to the office. No driver/broker assigned
    means the office, never nobody."""
    if document_type in ("pod", "bol"):
        if load.get("driver_id"):
            return {
                "type": "driver",
                "id": load["driver_id"],
                "label": load.get("driver_name") or "Driver",
            }
        return {"type": "office", "id": None, "label": "Office"}
    if document_type == "rate_confirmation":
        if load.get("broker_id"):
            return {
                "type": "broker",
                "id": load["broker_id"],
                "label": load.get("broker_name") or "Broker",
            }
        return {"type": "office", "id": None, "label": "Office"}
    return {"type": "office", "id": None, "label": "Office"}


def tasks_for_missing_paperwork(
    load: dict[str, Any],
    missing_types: list[str],
    org_name: str,
    *,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    """One task dict per missing required document type."""
    current = now or datetime.now(timezone.utc)
    due_at = current + timedelta(hours=48)
    tasks: list[dict[str, Any]] = []
    for document_type in missing_types:
        assignee = resolve_assignee(load, document_type)
        tasks.append(
            {
                "load_id": load.get("id"),
                "document_type": document_type,
                "assignee_type": assignee["type"],
                "assignee_id": assignee["id"],
                "assignee_label": assignee["label"],
                "status": "open",
                "message_draft": draft_message(
                    document_type,
                    load.get("load_number"),
                    assignee["type"],
                    assignee["label"],
                    org_name,
                    load.get("status", ""),
                ),
                "message_status": "draft",
                "source": "auto",
                "due_at": due_at.isoformat(),
            }
        )
    return tasks


def collection_summary(tasks: list[dict[str, Any]]) -> dict[str, int]:
    """Open/completed counts for a load's collection tasks."""
    open_count = sum(1 for t in tasks if t.get("status") in OPEN_STATUSES)
    completed = sum(1 for t in tasks if t.get("status") == "completed")
    return {"total": len(tasks), "open": open_count, "completed": completed}

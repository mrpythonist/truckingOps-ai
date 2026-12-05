"""Pure rules for driver communication (v0.7.4), mirroring the
TypeScript driverCommunicationService.

Rendering uses a strict placeholder allowlist. An unknown placeholder
refuses the render (fail closed) instead of silently dropping it.
Quiet hours are compared in UTC; an overnight window (e.g. 22:00-06:00)
wraps past midnight.
"""

from __future__ import annotations

import re
from datetime import datetime, time, timezone

ALLOWED_PLACEHOLDERS = (
    "driver_first_name",
    "driver_name",
    "load_number",
    "pickup_date",
    "delivery_date",
    "truck_unit",
    "broker_name",
    "load_status",
    "missing_documents",
)

BUILT_IN_TEMPLATES = {
    "pickup_reminder": (
        None,
        "Hi {{driver_first_name}}, reminder: pickup for load {{load_number}} "
        "is {{pickup_date}}. Please confirm when loaded.",
    ),
    "delivery_reminder": (
        None,
        "Hi {{driver_first_name}}, reminder: delivery for load {{load_number}} "
        "is {{delivery_date}}. Please send the signed POD when delivered.",
    ),
    "document_reminder": (
        None,
        "Hi {{driver_first_name}}, we still need documents for load {{load_number}}: "
        "{{missing_documents}}. Please send photos of the paperwork.",
    ),
    "status_update": (
        "Load {{load_number}} update",
        "Hi {{driver_first_name}}, load {{load_number}} is {{load_status}}. "
        "Pickup {{pickup_date}}, delivery {{delivery_date}}.",
    ),
    "custom": (
        None,
        "Hi {{driver_first_name}}, a message about load {{load_number}}.",
    ),
}

_PLACEHOLDER_RE = re.compile(r"\{\{\s*([a-z_]+)\s*\}\}")


def _format_date(value: str | None) -> str:
    if not value:
        return "not scheduled"
    try:
        return (
            datetime.fromisoformat(value.replace("Z", "+00:00")).strftime("%Y-%m-%d %H:%M") + " UTC"
        )
    except ValueError:
        return value


def render_template(template: str, context: dict) -> str:
    """Render a template. Unknown placeholders raise ValueError.

    A missing value renders as an empty string; a missing date renders
    as "not scheduled" — never invented.
    """
    unknown = sorted(
        {m.group(1) for m in _PLACEHOLDER_RE.finditer(template)} - set(ALLOWED_PLACEHOLDERS)
    )
    if unknown:
        raise ValueError(
            "Template uses unknown placeholder(s): "
            + ", ".join(unknown)
            + ". Allowed: "
            + ", ".join(ALLOWED_PLACEHOLDERS)
            + "."
        )

    def _replace(match: re.Match) -> str:
        name = match.group(1)
        if name in ("pickup_date", "delivery_date"):
            return _format_date(context.get(name))
        value = context.get(name)
        return "" if value is None else str(value)

    return _PLACEHOLDER_RE.sub(_replace, template)


def is_quiet_hours(
    quiet_hours_start: str | None,
    quiet_hours_end: str | None,
    at: datetime | None = None,
) -> bool:
    """True when `at` (UTC) falls inside the driver's quiet hours."""
    if not quiet_hours_start or not quiet_hours_end:
        return False
    at = at or datetime.now(timezone.utc)
    now_minutes = at.hour * 60 + at.minute
    start_h, start_m = (int(p) for p in quiet_hours_start.split(":"))
    end_h, end_m = (int(p) for p in quiet_hours_end.split(":"))
    start = start_h * 60 + start_m
    end = end_h * 60 + end_m
    if start == end:
        return False
    if start < end:
        return start <= now_minutes < end
    return now_minutes >= start or now_minutes < end


def quiet_hours_of(day_start: time, day_end: time) -> tuple[str, str]:
    return day_start.strftime("%H:%M"), day_end.strftime("%H:%M")

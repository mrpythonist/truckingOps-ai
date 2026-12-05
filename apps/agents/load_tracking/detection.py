"""Load-tracking detection rules (v0.7.1, Agent F).

Pure-function mirror of `apps/api/src/services/loadTrackingService.ts`.
Same constants, same rules:

- A "check-in" here is a fresh location update from the linked provider
  vehicle. A GPS ping is not a driver check-in and is never presented
  as one; the alert says "no location update", not "driver did not
  check in".
- MISSING_CHECKIN_MINUTES (60): no location update for a load in
  picked_up/in_transit for longer than this is a missing check-in.
- ETA_STALE_MINUTES (30): a provider ETA is usable only while the last
  position is fresher than this. A stale provider ETA never fires a
  delay alert; it raises an eta_stale alert instead. A manual ETA (set
  by a dispatcher) is trusted until the load is delivered.
- DELAY_GRACE_MINUTES (30): a usable ETA passed more than this long
  ago, with the load not delivered, is a delay.
- An ETA is NEVER invented: with no provider or manual ETA there is
  no ETA. No ETA is computed from stale or missing data.
"""

from __future__ import annotations

from datetime import datetime, timezone

MISSING_CHECKIN_MINUTES = 60
ETA_STALE_MINUTES = 30
DELAY_GRACE_MINUTES = 30

MONITORING_LOAD_STATUSES = ("dispatched", "picked_up", "in_transit")


def _parse(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def minutes_since(timestamp: str | None, now: datetime) -> int | None:
    """Whole minutes from timestamp to now; None when no timestamp."""
    parsed = _parse(timestamp)
    if parsed is None:
        return None
    return max(0, int((now - parsed).total_seconds() // 60))


def eta_is_usable(
    eta_at: str | None,
    eta_source: str,
    last_position_at: str | None,
    now: datetime,
) -> tuple[bool, bool]:
    """Return (usable, stale) for an ETA.

    No ETA -> (False, False). A manual ETA is usable. A provider ETA
    is usable only while the last position is fresh; otherwise it is
    stale. A stale ETA is never used for delay detection.
    """
    if not eta_at or _parse(eta_at) is None:
        return False, False
    if eta_source == "manual":
        return True, False
    since = minutes_since(last_position_at, now)
    if since is not None and since <= ETA_STALE_MINUTES:
        return True, False
    return False, True


def detect_missing_checkin(
    load_status: str,
    minutes_since_last_position: int | None,
    load_number: str,
    vehicle_external_id: str,
) -> dict[str, str] | None:
    """Missing check-in: no location update while the load is moving."""
    if load_status not in MONITORING_LOAD_STATUSES:
        return None
    if minutes_since_last_position is not None and (
        minutes_since_last_position <= MISSING_CHECKIN_MINUTES
    ):
        return None
    severity = (
        "critical"
        if minutes_since_last_position is not None and minutes_since_last_position > 240
        else "warning"
    )
    if minutes_since_last_position is None:
        message = (
            f"No location update has been received for vehicle "
            f"{vehicle_external_id} on load {load_number}."
        )
    else:
        message = (
            f"No location update for vehicle {vehicle_external_id} on load "
            f"{load_number} in {minutes_since_last_position} minutes "
            f"(threshold {MISSING_CHECKIN_MINUTES})."
        )
    return {"type": "missing_checkin", "severity": severity, "message": message}


def detect_eta_stale(
    eta_at: str | None,
    eta_source: str,
    last_position_at: str | None,
    load_number: str,
    now: datetime,
) -> dict[str, str] | None:
    """Stale ETA: a provider ETA with no fresh position behind it."""
    _usable, stale = eta_is_usable(eta_at, eta_source, last_position_at, now)
    if not stale:
        return None
    since = minutes_since(last_position_at, now)
    ago = f"{since} minutes ago" if since is not None else "never"
    return {
        "type": "eta_stale",
        "severity": "warning",
        "message": (
            f"The ETA for load {load_number} is stale: the last location "
            f"update was {ago}, so the ETA cannot be trusted."
        ),
    }


def detect_delay(
    eta_at: str | None,
    eta_source: str,
    last_position_at: str | None,
    load_status: str,
    load_number: str,
    now: datetime,
) -> dict[str, str] | None:
    """Delay: a usable ETA passed beyond the grace period, not delivered."""
    usable, _stale = eta_is_usable(eta_at, eta_source, last_position_at, now)
    if not usable or not eta_at or load_status == "delivered":
        return None
    eta = _parse(eta_at)
    if eta is None:
        return None
    overdue_minutes = int((now - eta).total_seconds() // 60)
    if overdue_minutes <= DELAY_GRACE_MINUTES:
        return None
    return {
        "type": "delay",
        "severity": "critical" if overdue_minutes > 120 else "warning",
        "message": (
            f"Load {load_number} is {overdue_minutes} minutes past its ETA "
            f"({eta_at}, source: {eta_source}) and has not been delivered."
        ),
    }


def detect_no_data(
    load_status: str,
    has_position: bool,
    load_number: str,
    vehicle_external_id: str,
) -> dict[str, str] | None:
    """No data: the linked vehicle has never reported a position."""
    if load_status not in MONITORING_LOAD_STATUSES or has_position:
        return None
    return {
        "type": "no_data",
        "severity": "warning",
        "message": (
            f"No tracking data is available for vehicle {vehicle_external_id} "
            f"on load {load_number}. Monitoring cannot confirm the load's position."
        ),
    }


def detect_all(
    *,
    load_number: str,
    load_status: str,
    vehicle_external_id: str,
    last_position_at: str | None,
    eta_at: str | None,
    eta_source: str,
    now: datetime,
) -> list[dict[str, str]]:
    """Run every detector; returns the alerts in evaluation order."""
    if load_status == "delivered":
        return []
    since = minutes_since(last_position_at, now)
    alerts: list[dict[str, str]] = []
    no_data = detect_no_data(
        load_status, last_position_at is not None, load_number, vehicle_external_id
    )
    if no_data:
        alerts.append(no_data)
    missing = detect_missing_checkin(load_status, since, load_number, vehicle_external_id)
    if missing:
        alerts.append(missing)
    stale = detect_eta_stale(eta_at, eta_source, last_position_at, load_number, now)
    if stale:
        alerts.append(stale)
    delay = detect_delay(eta_at, eta_source, last_position_at, load_status, load_number, now)
    if delay:
        alerts.append(delay)
    return alerts

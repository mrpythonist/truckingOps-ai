"""Operations intelligence rules (v0.8.2, Agent K).

Pure-function mirror of `apps/api/src/services/intelligenceService.ts`.
Same definitions, same rules:

- Delayed load: delivery_date in the past and status not delivered /
  invoiced / paid / cancelled. A load with no delivery date is never
  delayed — there is no date to be late by.
- Missing POD: a delivered / invoiced / paid load with no `pod`
  document row. Loads not yet delivered are excluded.
- Truck utilization: trucks assigned to a load overlapping the period,
  divided by total trucks. "Busy" means assigned to a load in the
  period; it says nothing about miles or hours.
- Revenue: delivered loads (sum of total_rate_cents), invoices issued
  (sum of total_cents), payments received (sum of amount_cents).
- Outstanding invoices reuse the v0.8.0 aging buckets (see
  payment_followup/aging.py); this module never redefines them.

Every function takes plain rows and returns plain data. No model call,
no invented number: a section with no rows reports zeros and empty
lists, never an estimate.
"""

from __future__ import annotations

from datetime import date

DELIVERED_STATUSES = ("delivered", "invoiced", "paid")
TERMINAL_STATUSES = ("delivered", "invoiced", "paid", "cancelled")


def parse_date(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def is_delayed(load: dict, as_of: date | None = None) -> bool:
    """True when a load is past its delivery date and not yet delivered."""
    ref = as_of or date.today()
    delivery = parse_date(load.get("delivery_date"))
    if delivery is None:
        return False
    if load.get("status") in TERMINAL_STATUSES:
        return False
    return delivery < ref


def days_late(load: dict, as_of: date | None = None) -> int:
    """Whole days past the delivery date; 0 when not delayed."""
    ref = as_of or date.today()
    delivery = parse_date(load.get("delivery_date"))
    if delivery is None or not is_delayed(load, ref):
        return 0
    return (ref - delivery).days


def has_pod(load_id: str, documents: list[dict] | None) -> bool:
    """True when a `pod` document row exists for the load."""
    for doc in documents or []:
        if doc.get("load_id") == load_id and doc.get("type") == "pod":
            return True
    return False


def missing_pod(load: dict, documents: list[dict] | None) -> bool:
    """True when a delivered load has no POD document."""
    if load.get("status") not in DELIVERED_STATUSES:
        return False
    if parse_date(load.get("delivery_date")) is None:
        return False
    return not has_pod(load.get("id", ""), documents)


def utilization_percent(busy_trucks: int, total_trucks: int) -> float:
    """Busy trucks as a percentage of the fleet, 2dp; 0 with no trucks."""
    if total_trucks <= 0:
        return 0.0
    return round((busy_trucks / total_trucks) * 100, 2)


def summarize_loads(loads: list[dict] | None) -> dict:
    """Load counts by status for a set of rows."""
    by_status: dict[str, int] = {}
    for load in loads or []:
        status = load.get("status") or "unknown"
        by_status[status] = by_status.get(status, 0) + 1
    total = sum(by_status.values())
    return {
        "total": total,
        "by_status": by_status,
        "delivered": by_status.get("delivered", 0),
        "in_transit": (
            by_status.get("in_transit", 0)
            + by_status.get("picked_up", 0)
            + by_status.get("dispatched", 0)
        ),
    }


def summarize_revenue(
    delivered_loads: list[dict] | None,
    invoices: list[dict] | None,
    payments: list[dict] | None,
) -> dict:
    """Revenue section from plain rows (totals are sums, nothing else)."""
    load_total = sum(int(load.get("total_rate_cents") or 0) for load in delivered_loads or [])
    invoice_total = sum(int(i.get("total_cents") or 0) for i in invoices or [])
    payment_total = sum(int(p.get("amount_cents") or 0) for p in payments or [])
    return {
        "delivered_loads": {
            "count": len(delivered_loads or []),
            "total_rate_cents": load_total,
        },
        "invoices_issued": {
            "count": len(invoices or []),
            "total_cents": invoice_total,
        },
        "payments_received": {
            "count": len(payments or []),
            "amount_cents": payment_total,
        },
    }


def summarize_exceptions(exceptions: list[dict] | None) -> dict:
    """Open exceptions counted by type and severity."""
    open_rows = [e for e in (exceptions or []) if e.get("status") == "open"]
    by_type: dict[str, int] = {}
    by_severity: dict[str, int] = {}
    for row in open_rows:
        by_type[row.get("type", "unknown")] = by_type.get(row.get("type", "unknown"), 0) + 1
        by_severity[row.get("severity", "unknown")] = (
            by_severity.get(row.get("severity", "unknown"), 0) + 1
        )
    return {"open_total": len(open_rows), "by_type": by_type, "by_severity": by_severity}

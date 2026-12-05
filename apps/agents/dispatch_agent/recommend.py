"""Dispatch recommendation rules (v0.7.2, Agent G).

Pure-function mirror of `apps/api/src/services/dispatchService.ts`.
Same rules:

- A driver is available only when active, CDL not expired, medical
  certificate not expired, and with no overlapping live load.
- A truck is available only when active and with no overlapping live
  load. A trailer is available only when active.
- Equipment compatibility is checked only when both sides are known
  (dry van / reefer / flatbed / step deck; 'van' matches 'dry van').
  A mismatch excludes the combination; an unknown side is compatible
  with a -10 penalty and a reason note.
- A schedule conflict is an overlap of the load's pickup→delivery
  window with another live load's window for the same driver/truck.
  Loads without dates cannot be overlap-checked; the recommendation
  says so instead of pretending otherwise.
- Score: 100 base; -10 per live load the driver/truck already carry
  (capped at 3 loads counted); -10 unknown trailer type; -10 no
  trailer. The score ranks; it never decides. Excluded candidates
  are returned with reasons.
"""

from __future__ import annotations

from datetime import date, datetime, timezone

LIVE_LOAD_STATUSES = ("dispatched", "picked_up", "in_transit")


def normalize_equipment(value: str | None) -> str | None:
    if not value:
        return None
    v = value.strip().lower()
    if v in ("van", "dry van", "dry-van"):
        return "dry van"
    if v in ("reefer", "refrigerated"):
        return "reefer"
    if v in ("flatbed", "flat bed"):
        return "flatbed"
    if v in ("step deck", "stepdeck", "step-deck"):
        return "step deck"
    return v


def equipment_compatible(load_equipment: str | None, trailer_type: str | None) -> bool:
    load = normalize_equipment(load_equipment)
    trailer = normalize_equipment(trailer_type)
    if not load or not trailer or load == "other" or trailer == "other":
        return True
    return load == trailer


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


def windows_overlap(
    a_start: str | None,
    a_end: str | None,
    b_start: str | None,
    b_end: str | None,
) -> bool:
    start_a, end_a = _parse(a_start), _parse(a_end)
    start_b, end_b = _parse(b_start), _parse(b_end)
    if not start_a or not end_a or not start_b or not end_b:
        return False
    return start_a < end_b and start_b < end_a


def driver_available(
    driver: dict, live_loads: list[dict], pickup_at: str | None, delivery_at: str | None
) -> list[dict]:
    """Return the reasons a driver is unavailable (empty = available)."""
    reasons: list[dict] = []
    if driver.get("status") != "active":
        reasons.append(
            {"code": "driver_inactive", "message": f"Driver is '{driver.get('status')}'."}
        )
    today = date.today().isoformat()
    if driver.get("cdl_expiry") and driver["cdl_expiry"] < today:
        reasons.append({"code": "cdl_expired", "message": f"CDL expired {driver['cdl_expiry']}."})
    if driver.get("medical_cert_expiry") and driver["medical_cert_expiry"] < today:
        reasons.append(
            {
                "code": "medical_cert_expired",
                "message": f"Medical certificate expired {driver['medical_cert_expiry']}.",
            }
        )
    mine = [load for load in live_loads if load.get("driver_id") == driver["id"]]
    for load in mine:
        if windows_overlap(
            pickup_at, delivery_at, load.get("pickup_date"), load.get("delivery_date")
        ):
            reasons.append(
                {
                    "code": "schedule_conflict",
                    "message": "Overlaps a live load in the pickup→delivery window.",
                }
            )
            break
    return reasons


def truck_available(
    truck: dict, live_loads: list[dict], pickup_at: str | None, delivery_at: str | None
) -> list[dict]:
    reasons: list[dict] = []
    if truck.get("status") != "active":
        reasons.append(
            {"code": "truck_not_active", "message": f"Truck is '{truck.get('status')}'."}
        )
    mine = [load for load in live_loads if load.get("truck_id") == truck["id"]]
    for load in mine:
        if windows_overlap(
            pickup_at, delivery_at, load.get("pickup_date"), load.get("delivery_date")
        ):
            reasons.append(
                {
                    "code": "schedule_conflict",
                    "message": "Overlaps a live load in the pickup→delivery window.",
                }
            )
            break
    return reasons


def score_combination(
    driver_live_count: int,
    truck_live_count: int,
    trailer: dict | None,
    load_equipment: str | None,
) -> tuple[int, list[dict]]:
    reasons: list[dict] = []
    score = 100
    workload = driver_live_count + truck_live_count
    score -= 10 * min(workload, 3)
    if workload > 0:
        reasons.append(
            {
                "code": "existing_workload",
                "message": f"Driver/truck already carry {workload} live load(s) (no overlap).",
            }
        )
    if trailer is None:
        score -= 10
        reasons.append(
            {
                "code": "no_trailer",
                "message": f"No compatible trailer on file for '{load_equipment}'."
                if load_equipment
                else "No trailer on file; dispatch without one.",
            }
        )
    elif not normalize_equipment(trailer.get("trailer_type")):
        score -= 10
        reasons.append(
            {
                "code": "trailer_type_unknown",
                "message": (
                    f"Trailer {trailer.get('unit_number')} has no recorded type; "
                    "compatibility unconfirmed."
                ),
            }
        )
    return max(0, score), reasons


def build_instructions(
    *,
    load_number: str,
    driver_name: str,
    truck_unit: str,
    trailer_unit: str | None,
    pickup_at: str | None,
    delivery_at: str | None,
    equipment_type: str | None,
) -> str:
    lines = [
        f"Dispatch {load_number}: driver {driver_name}, truck {truck_unit}"
        + (f", trailer {trailer_unit}." if trailer_unit else "."),
        f"Equipment: {equipment_type}."
        if equipment_type
        else "Equipment: not specified on the load.",
        f"Pickup: {pickup_at}." if pickup_at else "Pickup: no appointment on the load.",
        f"Delivery: {delivery_at}." if delivery_at else "Delivery: no appointment on the load.",
        "Confirm pickup and delivery with the broker; report delays immediately. "
        "Do not accept load changes from the road — call dispatch.",
    ]
    return "\n".join(lines)


def recommend(
    *,
    load: dict,
    drivers: list[dict],
    trucks: list[dict],
    trailers: list[dict],
    live_loads: list[dict],
) -> dict:
    """Rank driver/truck/trailer combinations for a load.

    Returns {recommendations: [...top 5...], excluded: [...]}. Excluded
    candidates carry their reasons; nothing is hidden.
    """
    pickup_at = load.get("pickup_date")
    delivery_at = load.get("delivery_date")
    excluded: list[dict] = []
    available_drivers: list[dict] = []
    for driver in drivers:
        reasons = driver_available(driver, live_loads, pickup_at, delivery_at)
        if reasons:
            excluded.append(
                {
                    "kind": "driver",
                    "id": driver["id"],
                    "name": f"{driver['first_name']} {driver['last_name']}",
                    "reasons": reasons,
                }
            )
        else:
            available_drivers.append(driver)
    available_trucks: list[dict] = []
    for truck in trucks:
        reasons = truck_available(truck, live_loads, pickup_at, delivery_at)
        if reasons:
            excluded.append(
                {
                    "kind": "truck",
                    "id": truck["id"],
                    "name": truck["unit_number"],
                    "reasons": reasons,
                }
            )
        else:
            available_trucks.append(truck)
    available_trailers = [t for t in trailers if t.get("status") == "active"]
    for trailer in [t for t in trailers if t.get("status") != "active"]:
        excluded.append(
            {
                "kind": "trailer",
                "id": trailer["id"],
                "name": trailer["unit_number"],
                "reasons": [
                    {
                        "code": "trailer_not_active",
                        "message": f"Trailer is '{trailer.get('status')}'.",
                    }
                ],
            }
        )

    recommendations: list[dict] = []
    for driver in available_drivers:
        for truck in available_trucks:
            compatible = [
                t
                for t in available_trailers
                if equipment_compatible(load.get("equipment_type"), t.get("trailer_type"))
            ]
            for trailer in [
                t
                for t in available_trailers
                if not equipment_compatible(load.get("equipment_type"), t.get("trailer_type"))
            ]:
                excluded.append(
                    {
                        "kind": "combination",
                        "id": f"{driver['id']}:{truck['id']}:{trailer['id']}",
                        "name": (
                            f"{driver['first_name']} {driver['last_name']} / "
                            f"{truck['unit_number']} / {trailer['unit_number']}"
                        ),
                        "reasons": [
                            {
                                "code": "equipment_mismatch",
                                "message": (
                                    f"Trailer type '{trailer.get('trailer_type') or 'unknown'}' "
                                    f"cannot carry '{load.get('equipment_type') or 'unknown'}'."
                                ),
                            }
                        ],
                    }
                )
            choices: list[dict | None] = compatible if compatible else [None]
            for trailer in choices:
                driver_live = len([ld for ld in live_loads if ld.get("driver_id") == driver["id"]])
                truck_live = len([ld for ld in live_loads if ld.get("truck_id") == truck["id"]])
                score, reasons = score_combination(
                    driver_live, truck_live, trailer, load.get("equipment_type")
                )
                if not pickup_at or not delivery_at:
                    reasons = reasons + [
                        {
                            "code": "window_unknown",
                            "message": (
                                "Load has no pickup/delivery dates; overlap could not "
                                "be checked against dated loads."
                            ),
                        }
                    ]
                recommendations.append(
                    {
                        "driver_id": driver["id"],
                        "driver_name": f"{driver['first_name']} {driver['last_name']}",
                        "truck_id": truck["id"],
                        "truck_unit": truck["unit_number"],
                        "trailer_id": trailer["id"] if trailer else None,
                        "trailer_unit": trailer["unit_number"] if trailer else None,
                        "score": score,
                        "reasons": reasons,
                    }
                )
    recommendations.sort(key=lambda r: (-r["score"], r["driver_name"], r["truck_unit"]))
    return {
        "load_id": load.get("id"),
        "load_number": load.get("load_number"),
        "window": {"pickup_at": pickup_at, "delivery_at": delivery_at},
        "recommendations": recommendations[:5],
        "excluded": excluded,
    }

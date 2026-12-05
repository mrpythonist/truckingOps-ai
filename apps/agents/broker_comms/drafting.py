"""Broker communication drafting rules (v0.7.3, Agent H).

Pure-function mirror of `apps/api/src/services/brokerCommunicationService.ts`.
Same rules:

- Inbound intent is classified by deterministic keyword rules (the
  same classifier the API uses for email): rate confirmation, BOL,
  POD, invoice, load-related, other.
- Drafts are built ONLY from real load context (status, dates, driver,
  truck, tracking state, document state). A draft never states a fact
  the platform does not have: a missing pickup date is written as
  "not scheduled", never invented.
- Unusual broker requests (rate change, cancellation, detention claim,
  lumper/chargeback, TONU, layover, new terms, renegotiation) are
  escalated and NEVER answered with a commitment.
"""

from __future__ import annotations

import re

UNUSUAL_REQUESTS = [
    (re.compile(r"rate (change|increase|decrease|adjust)", re.I), "rate change request"),
    (re.compile(r"cancel(\s|lation|led)?\s+(the\s+)?load", re.I), "cancellation request"),
    (re.compile(r"detention", re.I), "detention claim"),
    (re.compile(r"lumper", re.I), "lumper charge"),
    (re.compile(r"chargeback", re.I), "chargeback"),
    (re.compile(r"tonu", re.I), "truck-ordered-not-used claim"),
    (re.compile(r"layover", re.I), "layover claim"),
    (re.compile(r"new (terms|rate|price)", re.I), "new terms request"),
    (re.compile(r"renegotiat", re.I), "renegotiation request"),
]

LOAD_KEYWORDS = [
    "load number",
    "pickup",
    "delivery",
    "dispatch",
    "broker",
    "rate",
    "truck",
    "trailer",
    "detention",
    "lumper",
]


def detect_unusual_request(subject: str, body: str) -> str | None:
    """Return the reason an inbound request is unusual, or None."""
    text = f"{subject}\n{body}"
    for pattern, reason in UNUSUAL_REQUESTS:
        if pattern.search(text):
            return reason
    return None


def classify_inbound_intent(subject: str, body: str) -> dict:
    """Deterministic keyword classification of an inbound broker email."""
    text = f"{subject}\n{body}".lower()
    if "rate confirmation" in text or "rate con" in text:
        return {"classification": "rate_confirmation", "confidence": 0.95}
    if "bill of lading" in text or re.search(r"\bbol\b", text):
        return {"classification": "bol", "confidence": 0.9}
    if "proof of delivery" in text or re.search(r"\bpod\b", text):
        return {"classification": "pod", "confidence": 0.9}
    if "invoice" in text:
        return {"classification": "invoice", "confidence": 0.85}
    hits = sum(1 for keyword in LOAD_KEYWORDS if keyword in text)
    if hits >= 2:
        return {"classification": "load_related", "confidence": 0.7}
    if hits == 1:
        return {"classification": "load_related", "confidence": 0.55}
    return {"classification": "other", "confidence": 0.8}


def _fmt_date(value: str | None) -> str:
    if not value:
        return "not scheduled"
    return value


def build_draft_subject(kind: str, load_number: str) -> str:
    return {
        "status_update": f"Status update — load {load_number}",
        "pickup_confirmation": f"Pickup confirmation — load {load_number}",
        "delivery_confirmation": f"Delivery confirmation — load {load_number}",
        "missing_information": f"Information needed — load {load_number}",
    }.get(kind, f"Load {load_number}")


def build_draft_body(kind: str, context: dict) -> str:
    """Build a draft body from real load context only — no invented facts."""
    load_number = context.get("load_number") or ""
    lines: list[str] = []
    if kind == "status_update":
        lines.append(f"Load {load_number} status update.")
        lines.append(f"Current status: {context.get('status')}.")
        lines.append(f"Pickup: {_fmt_date(context.get('pickup_date'))}.")
        lines.append(f"Delivery: {_fmt_date(context.get('delivery_date'))}.")
        if context.get("driver_name"):
            lines.append(f"Driver: {context['driver_name']}.")
        if context.get("truck_unit"):
            lines.append(f"Truck: {context['truck_unit']}.")
        if context.get("tracking_status"):
            lines.append(f"Tracking: {context['tracking_status']}.")
        if context.get("tracking_last_position_at"):
            lines.append(
                f"Last location update: {_fmt_date(context['tracking_last_position_at'])}."
            )
        lines.append("Please let us know if anything on this load changes.")
    elif kind == "pickup_confirmation":
        lines.append(f"Confirming pickup for load {load_number}.")
        lines.append(f"Pickup: {_fmt_date(context.get('pickup_date'))}.")
        if context.get("driver_name"):
            lines.append(f"Driver: {context['driver_name']}.")
        if context.get("truck_unit"):
            lines.append(f"Truck: {context['truck_unit']}.")
        lines.append("We will confirm once the trailer is loaded and rolling.")
    elif kind == "delivery_confirmation":
        lines.append(f"Confirming delivery for load {load_number}.")
        lines.append(f"Delivery: {_fmt_date(context.get('delivery_date'))}.")
        if context.get("has_pod"):
            lines.append("The signed proof of delivery is on file.")
        else:
            lines.append(
                "The signed proof of delivery is not yet on file; "
                "we will send it as soon as it is received."
            )
        lines.append("Please confirm receipt and advise on payment timing.")
    elif kind == "missing_information":
        lines.append(f"Load {load_number}: we need the following to proceed.")
        missing = context.get("missing") or []
        if not missing:
            lines.append("Nothing is missing on this load at this time.")
        else:
            for item in missing:
                lines.append(f"- {item}")
        lines.append("Please send what you can so we can keep this load moving.")
    else:
        raise ValueError(f"unknown draft kind: {kind}")
    lines.append("")
    lines.append("Thank you,")
    lines.append("TruckingOps AI — dispatch")
    return "\n".join(lines)

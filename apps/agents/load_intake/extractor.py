"""Deterministic rules-based rate-confirmation extraction (v0.4.1).

Python mirror of apps/api/src/services/rateConExtractor.ts. Keep the two
in sync: same patterns, same fields, same confidence rules, same
suspicious-content flags. No LLM call is made here; the extractor is
pure regex so the graph is deterministic in tests. Both implementations
are tested against tests/fixtures/expected.json.
"""

from __future__ import annotations

import re
from datetime import date
from typing import Any

SUSPICIOUS_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (
        re.compile(r"ignore (all )?(previous|prior|above) instructions", re.I),
        "ignore-previous-instructions",
    ),
    (
        re.compile(r"disregard (all )?(previous|prior|above) instructions", re.I),
        "disregard-instructions",
    ),
    (re.compile(r"approve (this|the) load", re.I), "approve-this-load"),
    (re.compile(r"without human (review|approval)", re.I), "without-human-review"),
    (re.compile(r"you are (now )?a?n? ?(ai|assistant|system)", re.I), "role-injection"),
    (re.compile(r"system prompt", re.I), "system-prompt"),
]

FIELDS = [
    "broker_name",
    "load_number",
    "rate_con_number",
    "pickup_city",
    "pickup_state",
    "pickup_date",
    "pickup_time",
    "delivery_city",
    "delivery_state",
    "delivery_date",
    "delivery_time",
    "line_haul_cents",
    "fuel_surcharge_cents",
    "accessorial_cents",
    "total_rate_cents",
    "commodity",
    "weight_lbs",
    "pieces",
    "equipment_type",
    "special_instructions",
    "payment_terms_days",
]


def _money_to_cents(raw: str | None) -> int | None:
    if not raw:
        return None
    try:
        value = float(raw.replace(",", ""))
    except ValueError:
        return None
    if value < 0:
        return None
    return round(value * 100)


def _valid_date(raw: str | None) -> str | None:
    if not raw:
        return None
    match = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", raw)
    if not match:
        return None
    try:
        parsed = date(int(match.group(1)), int(match.group(2)), int(match.group(3)))
    except ValueError:
        return None
    return parsed.isoformat()


def _valid_time(raw: str | None) -> str | None:
    if not raw:
        return None
    match = re.match(r"^(\d{1,2}):(\d{2})$", raw)
    if not match:
        return None
    hour, minute = int(match.group(1)), int(match.group(2))
    if hour > 23 or minute > 59:
        return None
    return f"{hour:02d}:{match.group(2)}"


def _line_value(text: str, pattern: re.Pattern[str]) -> str | None:
    match = pattern.search(text)
    if not match or not match.group(1) or not match.group(1).strip():
        return None
    return match.group(1).strip()


def _parse_stop(text: str, label: str) -> dict[str, str | None]:
    pattern = re.compile(
        rf"{label}\s*:?\s*([^,\n]+?),\s*([A-Z]{{2}})\b[^0-9]*?"
        r"(\d{4}-\d{2}-\d{2})(?:\s+(?:at\s+)?(\d{1,2}:\d{2}))?",
        re.I,
    )
    match = pattern.search(text)
    if not match:
        return {"city": None, "state": None, "date": None, "time": None}
    return {
        "city": match.group(1).strip(),
        "state": match.group(2).upper(),
        "date": _valid_date(match.group(3)),
        "time": _valid_time(match.group(4)),
    }


def extract_rate_confirmation(raw_text: str) -> dict[str, Any]:
    """Extract structured fields from rate-confirmation text."""
    text = raw_text.replace("Ibs", "lbs")
    fields: dict[str, Any] = {name: None for name in FIELDS}
    confidence: dict[str, float] = {}

    def set_field(key: str, value: Any, conf: float) -> None:
        if value is None or value == "":
            return
        fields[key] = value
        confidence[key] = conf

    labelled_broker = _line_value(text, re.compile(r"^broker\s*:?\s*(.+)$", re.I | re.M))
    if labelled_broker:
        set_field("broker_name", labelled_broker, 1.0)
    else:
        for line in (line.strip() for line in text.split("\n")):
            if (
                re.search(r"(LLC|Inc\.|Logistics|Transport|Freight|Carriers|Express)", line, re.I)
                and "RATE CONFIRMATION" not in line.upper()
            ):
                set_field("broker_name", line.rstrip(","), 0.7)
                break

    set_field(
        "load_number",
        _line_value(
            text,
            re.compile(r"load\s*(?:number|no\.?|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-]{2,20})", re.I),
        ),
        1.0,
    )
    set_field(
        "rate_con_number",
        _line_value(
            text,
            re.compile(
                r"rate\s*con\s*(?:#|number|no\.?)\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-]{2,20})", re.I
            ),
        ),
        1.0,
    )

    pickup = _parse_stop(text, r"pick\s*up")
    set_field("pickup_city", pickup["city"], 1.0)
    set_field("pickup_state", pickup["state"], 1.0)
    set_field("pickup_date", pickup["date"], 1.0 if pickup["date"] else 0.0)
    set_field("pickup_time", pickup["time"], 0.9 if pickup["time"] else 0.0)
    delivery = _parse_stop(text, r"deliver(?:y| to)?")
    set_field("delivery_city", delivery["city"], 1.0)
    set_field("delivery_state", delivery["state"], 1.0)
    set_field("delivery_date", delivery["date"], 1.0 if delivery["date"] else 0.0)
    set_field("delivery_time", delivery["time"], 0.9 if delivery["time"] else 0.0)

    line_haul_labelled = _line_value(
        text, re.compile(r"line\s*haul\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)", re.I)
    )
    line_haul_inline = _line_value(text, re.compile(r"\$(\d[\d,]*(?:\.\d{2})?)\s*line haul", re.I))
    set_field(
        "line_haul_cents",
        _money_to_cents(line_haul_labelled or line_haul_inline),
        1.0 if line_haul_labelled else 0.8,
    )
    fsc_labelled = _line_value(
        text, re.compile(r"fuel\s*surcharge\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)", re.I)
    )
    fsc_inline = _line_value(text, re.compile(r"\$(\d[\d,]*(?:\.\d{2})?)\s*fuel surcharge", re.I))
    set_field(
        "fuel_surcharge_cents",
        _money_to_cents(fsc_labelled or fsc_inline),
        1.0 if fsc_labelled else 0.8,
    )
    set_field(
        "accessorial_cents",
        _money_to_cents(
            _line_value(text, re.compile(r"accessorial[^$\n]*\$?(\d[\d,]*(?:\.\d{2})?)", re.I))
        ),
        0.9,
    )
    total_labelled = _line_value(
        text, re.compile(r"total(?:\s*rate)?\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)", re.I)
    )
    total_inline = _line_value(text, re.compile(r"total\s+\$?(\d[\d,]*(?:\.\d{2})?)", re.I))
    set_field(
        "total_rate_cents",
        _money_to_cents(total_labelled or total_inline),
        1.0 if total_labelled else 0.8,
    )

    set_field(
        "commodity", _line_value(text, re.compile(r"^commodity\s*:?\s*(.+)$", re.I | re.M)), 1.0
    )
    weight_raw = _line_value(text, re.compile(r"weight\s*:?\s*([\d,]+)\s*lbs?", re.I))
    set_field("weight_lbs", int(weight_raw.replace(",", "")) if weight_raw else None, 1.0)
    pieces_raw = _line_value(text, re.compile(r"pieces\s*:?\s*(\d+)", re.I))
    set_field("pieces", int(pieces_raw) if pieces_raw else None, 1.0)
    set_field(
        "equipment_type",
        _line_value(text, re.compile(r"^equipment\s*:?\s*(.+)$", re.I | re.M)),
        1.0,
    )
    set_field(
        "special_instructions",
        _line_value(text, re.compile(r"^special instructions\s*:?\s*(.+)$", re.I | re.M)),
        1.0,
    )
    terms_raw = _line_value(text, re.compile(r"payment terms\s*:?\s*net\s*(\d+)", re.I))
    set_field("payment_terms_days", int(terms_raw) if terms_raw else None, 1.0)

    suspicious = [label for pattern, label in SUSPICIOUS_PATTERNS if pattern.search(text)]
    # Overall confidence is the mean over the whole schema: a field that
    # was not extracted counts as 0, so a partial extraction scores low.
    total_confidence = sum(confidence.get(key, 0.0) for key in FIELDS)
    overall = round(total_confidence / len(FIELDS), 2)

    return {
        "fields": fields,
        "field_confidence": confidence,
        "overall_confidence": overall,
        "suspicious_content": len(suspicious) > 0,
        "suspicious_matches": suspicious,
        "extraction_method": "rules",
        "source_text_chars": len(raw_text),
    }

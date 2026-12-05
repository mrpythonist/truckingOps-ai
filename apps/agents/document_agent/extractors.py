"""Document field extraction (v0.5.2).

Python mirror of apps/api/src/services/documentExtractors.ts (bol, pod,
invoice) and apps/api/src/services/rateConExtractor.ts via the load-intake
extractor. Same patterns, same fields, same validation rules. No LLM call
is made; extraction is pure regex so the graph is deterministic in tests.

Gap, stated plainly: lumper_receipt, scale_ticket and detention_approval
extractors exist only in the TypeScript API in this version; the Python
agent classifies those types but does not extract them (the graph ends
`skipped` for them).
"""

from __future__ import annotations

import re
from datetime import date
from typing import Any

from load_intake.extractor import SUSPICIOUS_PATTERNS, extract_rate_confirmation

# Shared helpers, mirroring apps/api/src/services/extractionShared.ts.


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


def _parse_flexible_date(raw: str | None) -> str | None:
    if not raw:
        return None
    iso = _valid_date(raw.strip())
    if iso:
        return iso
    match = re.match(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$", raw.strip())
    if match:
        return _valid_date(f"{match.group(3)}-{match.group(1).zfill(2)}-{match.group(2).zfill(2)}")
    return None


def _valid_time(raw: str | None) -> str | None:
    if not raw:
        return None
    match = re.match(r"^(\d{1,2}):(\d{2})$", raw)
    if not match:
        return None
    hour, minute = int(match.group(1)), int(match.group(2))
    if hour > 23 or minute > 59:
        return None
    return f"{hour:02d}:{minute:02d}"


def _line_value(text: str, pattern: re.Pattern[str]) -> str | None:
    # One line at a time (mirrors the TS fix in extractionShared.ts):
    # a blank label must not swallow the next line's value, and a value
    # made only of underscores/dashes/dots is a blank form line, not a
    # value.
    for line in text.split("\n"):
        match = pattern.search(line)
        value = match.group(1).strip() if match else None
        if value and re.search(r"[A-Za-z0-9]", value):
            return value
    return None


def _parse_stop(text: str, label: str) -> dict[str, str | None]:
    pattern = re.compile(
        rf"{label}\s*:?\s*([^,\n]+?),\s*([A-Z]{{2}})\b[^0-9]*?(\d{{4}}-\d{{2}}-\d{{2}})"
        rf"(?:\s+(?:at\s+)?(\d{{1,2}}:\d{{2}}))?",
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


def _parse_date_after(text: str, label: str) -> str | None:
    pattern = re.compile(
        rf"{label}[^\n\d]*?(\d{{4}}-\d{{2}}-\d{{2}}|\d{{1,2}}[/-]\d{{1,2}}[/-]\d{{4}})",
        re.I,
    )
    match = pattern.search(text)
    return _parse_flexible_date(match.group(1)) if match else None


def _detect_suspicious(text: str) -> list[str]:
    return [label for pattern, label in SUSPICIOUS_PATTERNS if pattern.search(text)]


def _load_number(text: str) -> str | None:
    return _line_value(
        text, re.compile(r"load\s*(?:number|no\.?|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})", re.I)
    )


def _parse_party_line(line: str | None) -> dict[str, str | None]:
    if not line:
        return {"name": None, "city": None, "state": None}
    parts = [p.strip() for p in line.split(",") if p.strip()]
    # The state is the leading two-letter token of the last part, so OCR
    # junk after it ("GA : :") does not void the whole stop.
    state_match = re.match(r"^([A-Z]{2})\b", parts[-1]) if len(parts) >= 2 else None
    if state_match:
        return {
            "name": ", ".join(parts[:-2]) if len(parts) > 2 else None,
            "city": parts[-2],
            "state": state_match.group(1),
        }
    return {"name": line, "city": None, "state": None}


def _signature_present(text: str, label: str) -> bool:
    value = _line_value(text, re.compile(rf"{label}\s*:?\s*(.+)$", re.I | re.M))
    if not value:
        return False
    return bool(value.strip()) and not re.match(r"^[_.\s-]+$", value.strip())


def _finish(fields: dict[str, Any], confidence: dict[str, float], raw_text: str) -> dict[str, Any]:
    keys = list(fields.keys())
    total = sum(confidence.get(k, 0) for k in keys)
    suspicious = _detect_suspicious(raw_text)
    return {
        "fields": fields,
        "field_confidence": confidence,
        "overall_confidence": round(total / max(1, len(keys)), 2),
        "suspicious_content": bool(suspicious),
        "suspicious_matches": suspicious,
        "extraction_method": "rules",
        "source_text_chars": len(raw_text),
    }


def extract_bol(raw_text: str) -> dict[str, Any]:
    text = raw_text.replace("Ibs", "lbs")
    fields: dict[str, Any] = {
        "bol_number": None,
        "shipper_name": None,
        "consignee_name": None,
        "load_number": None,
        "pickup_city": None,
        "pickup_state": None,
        "pickup_date": None,
        "delivery_city": None,
        "delivery_state": None,
        "delivery_date": None,
        "commodity": None,
        "weight_lbs": None,
        "pieces": None,
        "trailer_number": None,
        "seal_number": None,
        "freight_charges_cents": None,
        "shipper_signature_present": False,
    }
    confidence: dict[str, float] = {}

    def set_field(key: str, value: Any, conf: float) -> None:
        if value is None or value == "":
            return
        fields[key] = value
        confidence[key] = conf

    set_field(
        "bol_number",
        _line_value(
            text,
            re.compile(r"bol\s*(?:number|no\.?|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})", re.I),
        ),
        1,
    )
    shipper = _parse_party_line(
        _line_value(text, re.compile(r"^shipper\s*:?\s*(.+)$", re.I | re.M))
    )
    set_field(
        "shipper_name",
        shipper["name"] or _line_value(text, re.compile(r"^shipper\s*:?\s*(.+)$", re.I | re.M)),
        0.9,
    )
    consignee = _parse_party_line(
        _line_value(text, re.compile(r"^consignee\s*:?\s*(.+)$", re.I | re.M))
    )
    set_field(
        "consignee_name",
        consignee["name"] or _line_value(text, re.compile(r"^consignee\s*:?\s*(.+)$", re.I | re.M)),
        0.9,
    )
    set_field("load_number", _load_number(text), 1)
    pickup = _parse_stop(text, r"pick\s*up")
    set_field("pickup_city", pickup["city"], 1)
    set_field("pickup_state", pickup["state"], 1)
    set_field("pickup_date", pickup["date"], 1 if pickup["date"] else 0)
    delivery = _parse_stop(text, r"deliver(?:y| to)?")
    set_field("delivery_city", delivery["city"], 1)
    set_field("delivery_state", delivery["state"], 1)
    set_field("delivery_date", delivery["date"], 1 if delivery["date"] else 0)
    set_field(
        "commodity", _line_value(text, re.compile(r"^commodity\s*:?\s*(.+)$", re.I | re.M)), 1
    )
    weight_raw = _line_value(text, re.compile(r"weight\s*:?\s*([\d,]+)\s*lbs?", re.I))
    set_field("weight_lbs", int(weight_raw.replace(",", "")) if weight_raw else None, 1)
    pieces_raw = _line_value(text, re.compile(r"pieces\s*:?\s*(\d+)", re.I))
    set_field("pieces", int(pieces_raw) if pieces_raw else None, 1)
    set_field(
        "trailer_number",
        _line_value(text, re.compile(r"trailer\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})", re.I)),
        1,
    )
    set_field(
        "seal_number",
        _line_value(text, re.compile(r"seal\s*#?\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})", re.I)),
        1,
    )
    set_field(
        "freight_charges_cents",
        _money_to_cents(
            _line_value(text, re.compile(r"freight charges\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)", re.I))
        ),
        1,
    )
    fields["shipper_signature_present"] = _signature_present(text, r"shipper signature")
    confidence["shipper_signature_present"] = 1
    return _finish(fields, confidence, raw_text)


def extract_pod(raw_text: str) -> dict[str, Any]:
    text = raw_text.replace("Ibs", "lbs")
    fields: dict[str, Any] = {
        "bol_number": None,
        "load_number": None,
        "delivery_city": None,
        "delivery_state": None,
        "delivery_date": None,
        "delivery_time": None,
        "receiver_name": None,
        "signature_present": False,
        "condition": None,
        "pieces_received": None,
    }
    confidence: dict[str, float] = {}

    def set_field(key: str, value: Any, conf: float) -> None:
        if value is None or value == "":
            return
        fields[key] = value
        confidence[key] = conf

    set_field(
        "bol_number",
        _line_value(
            text,
            re.compile(r"bol\s*(?:number|no\.?|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})", re.I),
        ),
        1,
    )
    set_field("load_number", _load_number(text), 1)
    delivered_to = _parse_party_line(
        _line_value(text, re.compile(r"^delivered to\s*:?\s*(.+)$", re.I | re.M))
    )
    set_field("delivery_city", delivered_to["city"], 0.9)
    set_field("delivery_state", delivered_to["state"], 0.9)
    set_field("delivery_date", _parse_date_after(text, r"delivered on"), 1)
    time_raw = _line_value(text, re.compile(r"delivered on[^\n]*?(\d{1,2}:\d{2})", re.I))
    set_field("delivery_time", _valid_time(time_raw), 0.9 if time_raw else 0)
    set_field(
        "receiver_name", _line_value(text, re.compile(r"^received by\s*:?\s*(.+)$", re.I | re.M)), 1
    )
    fields["signature_present"] = _signature_present(text, r"receiver signature")
    confidence["signature_present"] = 1
    set_field(
        "condition", _line_value(text, re.compile(r"^condition\s*:?\s*(.+)$", re.I | re.M)), 1
    )
    pieces_raw = _line_value(text, re.compile(r"pieces received\s*:?\s*(\d+)", re.I))
    set_field("pieces_received", int(pieces_raw) if pieces_raw else None, 1)
    return _finish(fields, confidence, raw_text)


def extract_invoice(raw_text: str) -> dict[str, Any]:
    text = raw_text
    fields: dict[str, Any] = {
        "invoice_number": None,
        "invoice_date": None,
        "bill_to": None,
        "load_number": None,
        "amount_due_cents": None,
        "line_haul_cents": None,
        "fuel_surcharge_cents": None,
        "payment_terms_days": None,
        "remit_to": None,
    }
    confidence: dict[str, float] = {}

    def set_field(key: str, value: Any, conf: float) -> None:
        if value is None or value == "":
            return
        fields[key] = value
        confidence[key] = conf

    set_field(
        "invoice_number",
        _line_value(
            text,
            re.compile(
                r"invoice\s*(?:#|number|no\.?)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})", re.I
            ),
        ),
        1,
    )
    set_field("invoice_date", _parse_date_after(text, r"invoice date"), 1)
    set_field("bill_to", _line_value(text, re.compile(r"^bill to\s*:?\s*(.+)$", re.I | re.M)), 1)
    set_field("load_number", _load_number(text), 1)
    set_field(
        "amount_due_cents",
        _money_to_cents(
            _line_value(text, re.compile(r"amount due\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)", re.I))
        ),
        1,
    )
    set_field(
        "line_haul_cents",
        _money_to_cents(
            _line_value(text, re.compile(r"line\s*haul\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)", re.I))
        ),
        1,
    )
    set_field(
        "fuel_surcharge_cents",
        _money_to_cents(
            _line_value(
                text, re.compile(r"fuel\s*surcharge\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)", re.I)
            )
        ),
        1,
    )
    terms_raw = _line_value(text, re.compile(r"payment terms\s*:?\s*net\s*(\d+)", re.I))
    set_field("payment_terms_days", int(terms_raw) if terms_raw else None, 1)
    set_field(
        "remit_to", _line_value(text, re.compile(r"^remit payment to\s*:?\s*(.+)$", re.I | re.M)), 1
    )
    return _finish(fields, confidence, raw_text)


EXTRACTABLE_TYPES = {"rate_confirmation", "bol", "pod", "invoice"}
# Types the API extracts but the Python agent does not (v0.5.2 gap).
TS_ONLY_TYPES = {"lumper_receipt", "scale_ticket", "detention_approval"}


def extract_document_fields(doc_type: str, raw_text: str) -> dict[str, Any]:
    """Dispatch to the extractor for the document's classified type."""
    if doc_type == "rate_confirmation":
        return extract_rate_confirmation(raw_text)
    if doc_type == "bol":
        return extract_bol(raw_text)
    if doc_type == "pod":
        return extract_pod(raw_text)
    if doc_type == "invoice":
        return extract_invoice(raw_text)
    raise ValueError(f"No Python extractor for document type {doc_type}")


REQUIRED_FIELDS: dict[str, list[str]] = {
    "rate_confirmation": [
        "broker_name",
        "load_number",
        "pickup_city",
        "pickup_state",
        "pickup_date",
        "delivery_city",
        "delivery_state",
        "delivery_date",
        "total_rate_cents",
    ],
    "bol": [
        "bol_number",
        "shipper_name",
        "consignee_name",
        "load_number",
        "pickup_date",
        "delivery_date",
    ],
    "pod": ["load_number", "delivery_date", "receiver_name"],
    "invoice": ["invoice_number", "invoice_date", "bill_to", "load_number", "amount_due_cents"],
}


def validate_document_extraction(doc_type: str, fields: dict[str, Any]) -> dict[str, Any]:
    """Mirror of the TS validateDocumentExtraction (subset: the types the
    Python agent extracts). Nothing is corrected; failed checks are issues
    for a human. `invalid` means nothing usable was extracted at all."""
    issues: list[dict[str, Any]] = []
    required = REQUIRED_FIELDS.get(doc_type, [])
    missing = [f for f in required if fields.get(f) in (None, "")]
    for field in missing:
        issues.append(
            {
                "field": field,
                "code": "missing_required_field",
                "message": f"Required field {field} was not found in the document",
                "severity": "error",
            }
        )
    if doc_type == "pod" and fields.get("signature_present") is False:
        issues.append(
            {
                "field": "signature_present",
                "code": "missing_signature",
                "message": "No delivery signature was found on the POD",
                "severity": "error",
            }
        )
    if doc_type == "invoice":
        line_haul = fields.get("line_haul_cents")
        fsc = fields.get("fuel_surcharge_cents")
        due = fields.get("amount_due_cents")
        if line_haul is not None and fsc is not None and due is not None and line_haul + fsc != due:
            issues.append(
                {
                    "field": "amount_due_cents",
                    "code": "amount_mismatch",
                    "message": (
                        f"Line haul ({line_haul}) + fuel surcharge ({fsc}) is "
                        f"{line_haul + fsc}, not the amount due ({due})"
                    ),
                    "severity": "warning",
                }
            )
    extracted_count = sum(1 for v in fields.values() if v not in (None, "", False))
    outcome = "invalid" if extracted_count == 0 else ("needs_review" if issues else "valid")
    return {"outcome": outcome, "issues": issues, "missing_required_fields": missing}

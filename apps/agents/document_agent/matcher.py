"""Document matching (v0.5.3).

Pure-function mirror of the TypeScript matching service
(apps/api/src/services/documentMatching.ts). No database access here:
the caller passes plain dicts, so the same rules can be tested without
a Postgres instance and reused by the graph later.

Rules mirrored exactly:
- A document matches a load only on an exact load-number match. A POD
  for the wrong load never matches; a load number shared by two loads
  is ambiguous and matches neither.
- A signed BOL satisfies the POD requirement (its classification lists
  `pod` as a secondary type), so no second file is needed.
- Duplicates are detected on the document's identity field. A document
  with no identity value cannot be proven a duplicate.
- A missing page is detected when the text declares more pages
  ("Page X of Y") than the file actually has.
- Amounts are compared, never corrected.
"""

from __future__ import annotations

import re
from typing import Any

IDENTITY_FIELDS: dict[str, str] = {
    "bol": "bol_number",
    "pod": "bol_number",
    "invoice": "invoice_number",
    "lumper_receipt": "receipt_number",
    "scale_ticket": "ticket_number",
    "rate_confirmation": "broker_name",
}

CHECKLIST_TYPES = ["rate_confirmation", "bol", "pod", "invoice"]


def required_document_types(status: str) -> list[str]:
    """Required paperwork per load status (same lists as the API)."""
    required: list[str] = []
    if status not in ("draft", "cancelled", "exception"):
        required.append("rate_confirmation")
    if status in ("picked_up", "in_transit", "delivered", "invoiced", "paid"):
        required.append("bol")
    if status in ("delivered", "invoiced", "paid"):
        required.append("pod")
    if status in ("invoiced", "paid"):
        required.append("invoice")
    return required


def paperwork_checklist(load_status: str, documents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Per-type checklist for a load. Each document is a dict with
    `type`, `id`, and `secondary_types` (a list, possibly empty)."""
    required = required_document_types(load_status)
    items: list[dict[str, Any]] = []
    for doc_type in CHECKLIST_TYPES:
        by_type = [d for d in documents if d.get("type") == doc_type]
        satisfied = len(by_type) > 0
        document_ids = [d.get("id") for d in by_type]
        if doc_type == "pod" and not satisfied:
            # A signed BOL doubles as the POD.
            bol_as_pod = [
                d
                for d in documents
                if d.get("type") == "bol" and "pod" in (d.get("secondary_types") or [])
            ]
            if bol_as_pod:
                satisfied = True
                document_ids = [d.get("id") for d in bol_as_pod]
        items.append(
            {
                "type": doc_type,
                "required": doc_type in required,
                "satisfied": satisfied,
                "document_ids": document_ids,
            }
        )
    return items


def match_by_load_number(
    documents: list[dict[str, Any]], loads: list[dict[str, Any]]
) -> dict[str, Any]:
    """Match each document to a load by extracted load number.

    Documents and loads are dicts; documents carry
    `fields: {"load_number": ...}`, loads carry `load_number` and `id`.
    Returns {"matches": {document_id: load_id | None}, "discrepancies":
    [...]} with `wrong_load` / `ambiguous_load_number` entries.
    """
    matches: dict[str, str | None] = {}
    discrepancies: list[dict[str, Any]] = []
    by_number: dict[str, list[dict[str, Any]]] = {}
    for load in loads:
        by_number.setdefault(load.get("load_number"), []).append(load)
    for doc in documents:
        load_number = (doc.get("fields") or {}).get("load_number")
        if not load_number:
            matches[doc.get("id")] = None
            continue
        candidates = by_number.get(load_number, [])
        if not candidates:
            matches[doc.get("id")] = None
            discrepancies.append(
                {
                    "document_id": doc.get("id"),
                    "load_id": None,
                    "type": "wrong_load",
                    "severity": "error",
                    "details": {"load_number": load_number},
                }
            )
        elif len(candidates) > 1:
            matches[doc.get("id")] = None
            discrepancies.append(
                {
                    "document_id": doc.get("id"),
                    "load_id": None,
                    "type": "ambiguous_load_number",
                    "severity": "error",
                    "details": {
                        "load_number": load_number,
                        "candidate_load_ids": [c.get("id") for c in candidates],
                    },
                }
            )
        else:
            matches[doc.get("id")] = candidates[0].get("id")
    return {"matches": matches, "discrepancies": discrepancies}


def find_duplicate_documents(documents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Find documents that repeat another document's identity field.

    Each document is a dict with `id`, `type`, and `fields`. Only
    documents already matched to the same load are compared — the
    caller groups them by load first (here, by the `load_id` key).
    """
    seen: dict[tuple[str, str, str, Any], dict[str, Any]] = {}
    duplicates: list[dict[str, Any]] = []
    for doc in documents:
        identity_field = IDENTITY_FIELDS.get(doc.get("type", ""))
        if not identity_field:
            continue
        value = (doc.get("fields") or {}).get(identity_field)
        if value in (None, ""):
            continue
        key = (doc.get("load_id"), doc.get("type"), identity_field, value)
        if key in seen:
            duplicates.append(
                {
                    "document_id": doc.get("id"),
                    "load_id": doc.get("load_id"),
                    "type": "duplicate",
                    "severity": "warning",
                    "details": {
                        "identity_field": identity_field,
                        "identity_value": value,
                        "duplicate_of_document_id": seen[key].get("id"),
                    },
                }
            )
        else:
            seen[key] = doc
    return duplicates


def detect_missing_page(text: str, page_count: int) -> dict[str, Any] | None:
    """Return the missing-page evidence when the text declares more
    pages than the file has, else None."""
    declared = [int(m.group(2)) for m in re.finditer(r"page\s+(\d+)\s+of\s+(\d+)", text, re.I)]
    if not declared:
        return None
    declared_pages = max(declared)
    if declared_pages <= page_count:
        return None
    return {"declared_pages": declared_pages, "actual_pages": page_count}


def check_invoice_amount(
    amount_due_cents: int | None, load_total_rate_cents: int | None
) -> dict[str, Any] | None:
    """Return the amount-mismatch discrepancy when the invoice total
    differs from the load rate, else None."""
    if amount_due_cents is None or load_total_rate_cents is None:
        return None
    if amount_due_cents == load_total_rate_cents:
        return None
    return {
        "type": "amount_mismatch",
        "severity": "warning",
        "details": {
            "amount_due_cents": amount_due_cents,
            "load_total_rate_cents": load_total_rate_cents,
        },
    }

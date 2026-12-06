"""Compliance monitoring rules (v0.8.1, Agent J).

Pure-function mirror of `apps/api/src/services/complianceService.ts`.
Same constants, same rules:

- EXPIRING_SOON_DAYS (30): an expiry within 30 days is expiring_soon;
  past expiry is expired. An expiry the platform does not have is
  missing — never assumed present.
- FLAG ONLY, NEVER CERTIFY: these functions produce flags (expired,
  expiring soon, missing) with a source, a rule, and a state. They
  never produce a compliance verdict, and nothing here says a driver
  is qualified or cleared for dispatch.
- Driver CDL and medical certificate come from the driver record;
  truck registration, insurance, and annual inspection, and trailer
  annual inspection, come only from recorded compliance documents. An
  absent row is a missing flag, never a pass.
"""

from __future__ import annotations

from datetime import date

EXPIRING_SOON_DAYS = 30

TASK_KIND_FOR_DOCUMENT = {
    "cdl": "cdl_renewal",
    "medical_certificate": "medical_renewal",
    "drug_test": "drug_test",
    "vehicle_registration": "registration_renewal",
    "vehicle_insurance": "insurance_renewal",
    "annual_inspection": "inspection_due",
    "other": "dqf_review",
}

FLAG_TITLES = {
    "cdl": "CDL renewal needed",
    "medical_certificate": "Medical certificate renewal needed",
    "drug_test": "Drug test document needed",
    "vehicle_registration": "Vehicle registration renewal needed",
    "vehicle_insurance": "Vehicle insurance renewal needed",
    "annual_inspection": "Annual inspection due",
    "other": "Compliance document review needed",
}


def classify_expiry(expiry_date: str | None, today: date | None = None) -> dict:
    """Expiry classification: expired / expiring_soon / missing / valid."""
    ref = today or date.today()
    if not expiry_date:
        return {"state": "missing", "days_until_expiry": None}
    try:
        due = date.fromisoformat(expiry_date[:10])
    except ValueError:
        return {"state": "missing", "days_until_expiry": None}
    days = (due - ref).days
    if days < 0:
        return {"state": "expired", "days_until_expiry": days}
    if days <= EXPIRING_SOON_DAYS:
        return {"state": "expiring_soon", "days_until_expiry": days}
    return {"state": "valid", "days_until_expiry": days}


def _flag(
    subject_type: str,
    subject_id: str,
    subject_name: str,
    kind: str,
    state: str,
    expiry_date: str | None,
    days_until_expiry: int | None,
    rule: str,
    source: str,
) -> dict:
    return {
        "subject_type": subject_type,
        "subject_id": subject_id,
        "subject_name": subject_name,
        "kind": kind,
        "state": state,
        "expiry_date": expiry_date,
        "days_until_expiry": days_until_expiry,
        "rule": rule,
        "source": source,
    }


def expiry_wording(state: str) -> str:
    """Human wording for an expiry state: 'past' or 'within 30 days'."""
    return "past" if state == "expired" else "within 30 days"


def build_flags(
    drivers: list[dict] | None,
    trucks: list[dict] | None,
    trailers: list[dict] | None,
    documents: list[dict] | None,
    today: date | None = None,
) -> list[dict]:
    """All expired / expiring-soon / missing flags for the given subjects."""
    ref = today or date.today()
    docs = documents or []
    flags: list[dict] = []

    for driver in drivers or []:
        name = (
            " ".join(part for part in (driver.get("first_name"), driver.get("last_name")) if part)
            or "Unnamed driver"
        )
        if not driver.get("cdl_number"):
            flags.append(
                _flag(
                    "driver",
                    driver["id"],
                    name,
                    "cdl",
                    "missing",
                    driver.get("cdl_expiry"),
                    None,
                    "A driver needs a CDL number on file.",
                    "drivers.cdl_number",
                )
            )
        else:
            result = classify_expiry(driver.get("cdl_expiry"), ref)
            if result["state"] != "valid":
                flags.append(
                    _flag(
                        "driver",
                        driver["id"],
                        name,
                        "cdl",
                        result["state"],
                        driver.get("cdl_expiry"),
                        result["days_until_expiry"],
                        f"CDL expiry is {expiry_wording(result['state'])}.",
                        "drivers.cdl_expiry",
                    )
                )
        result = classify_expiry(driver.get("medical_cert_expiry"), ref)
        if result["state"] != "valid":
            rule = (
                "A driver needs a medical certificate expiry on file."
                if result["state"] == "missing"
                else f"Medical certificate expiry is {expiry_wording(result['state'])}."
            )
            flags.append(
                _flag(
                    "driver",
                    driver["id"],
                    name,
                    "medical_certificate",
                    result["state"],
                    driver.get("medical_cert_expiry"),
                    result["days_until_expiry"],
                    rule,
                    "drivers.medical_cert_expiry",
                )
            )
        for doc in [d for d in docs if d.get("driver_id") == driver["id"]]:
            if doc.get("kind") in ("cdl", "medical_certificate"):
                continue
            if not doc.get("expiry_date"):
                continue
            result = classify_expiry(doc.get("expiry_date"), ref)
            if result["state"] != "valid":
                flags.append(
                    _flag(
                        "driver",
                        driver["id"],
                        name,
                        doc["kind"],
                        result["state"],
                        doc.get("expiry_date"),
                        result["days_until_expiry"],
                        (
                            f"Recorded {doc['kind']} document expiry is "
                            f"{expiry_wording(result['state'])}."
                        ),
                        f"compliance_documents:{doc.get('id')}",
                    )
                )

    for truck in trucks or []:
        label = f"Truck {truck.get('unit_number')}"
        truck_docs = [d for d in docs if d.get("truck_id") == truck["id"]]
        for kind in ("vehicle_registration", "vehicle_insurance", "annual_inspection"):
            row = next((d for d in truck_docs if d.get("kind") == kind), None)
            if row is None:
                flags.append(
                    _flag(
                        "truck",
                        truck["id"],
                        label,
                        kind,
                        "missing",
                        None,
                        None,
                        f"No {kind.replace('_', ' ')} document recorded for this truck.",
                        "compliance_documents:absent",
                    )
                )
                continue
            if not row.get("expiry_date"):
                continue
            result = classify_expiry(row.get("expiry_date"), ref)
            if result["state"] != "valid":
                flags.append(
                    _flag(
                        "truck",
                        truck["id"],
                        label,
                        kind,
                        result["state"],
                        row.get("expiry_date"),
                        result["days_until_expiry"],
                        (
                            f"Recorded {kind.replace('_', ' ')} expiry is "
                            f"{expiry_wording(result['state'])}."
                        ),
                        f"compliance_documents:{row.get('id')}",
                    )
                )

    for trailer in trailers or []:
        label = f"Trailer {trailer.get('unit_number')}"
        row = next(
            (
                d
                for d in docs
                if d.get("trailer_id") == trailer["id"] and d.get("kind") == "annual_inspection"
            ),
            None,
        )
        if row is None:
            flags.append(
                _flag(
                    "trailer",
                    trailer["id"],
                    label,
                    "annual_inspection",
                    "missing",
                    None,
                    None,
                    "No annual inspection document recorded for this trailer.",
                    "compliance_documents:absent",
                )
            )
            continue
        if row.get("expiry_date"):
            result = classify_expiry(row.get("expiry_date"), ref)
            if result["state"] != "valid":
                flags.append(
                    _flag(
                        "trailer",
                        trailer["id"],
                        label,
                        "annual_inspection",
                        result["state"],
                        row.get("expiry_date"),
                        result["days_until_expiry"],
                        f"Recorded annual inspection expiry is {expiry_wording(result['state'])}.",
                        f"compliance_documents:{row.get('id')}",
                    )
                )

    return flags


def dqf_checklist(
    driver: dict, documents: list[dict] | None, today: date | None = None
) -> list[dict]:
    """Driver qualification file: a checklist, not a verdict."""
    ref = today or date.today()
    docs = documents or []
    items: list[dict] = []
    cdl = classify_expiry(driver.get("cdl_expiry"), ref)
    items.append(
        {
            "item": "CDL on file",
            "state": "missing" if not driver.get("cdl_number") else cdl["state"],
            "detail": (
                "No CDL number recorded."
                if not driver.get("cdl_number")
                else f"CDL {driver.get('cdl_number')}"
                + (f" ({driver.get('cdl_state')})" if driver.get("cdl_state") else "")
                + "."
            ),
            "source": "drivers.cdl_number / drivers.cdl_expiry",
            "expiry_date": driver.get("cdl_expiry"),
            "days_until_expiry": cdl["days_until_expiry"],
        }
    )
    med = classify_expiry(driver.get("medical_cert_expiry"), ref)
    items.append(
        {
            "item": "Medical certificate",
            "state": med["state"],
            "detail": (
                "No medical certificate expiry recorded."
                if med["state"] == "missing"
                else f"Medical certificate expiry {driver.get('medical_cert_expiry')}."
            ),
            "source": "drivers.medical_cert_expiry",
            "expiry_date": driver.get("medical_cert_expiry"),
            "days_until_expiry": med["days_until_expiry"],
        }
    )
    for doc in [d for d in docs if d.get("driver_id") == driver["id"]]:
        if doc.get("kind") in ("cdl", "medical_certificate"):
            continue
        result = classify_expiry(doc.get("expiry_date"), ref)
        items.append(
            {
                "item": f"Document: {doc['kind'].replace('_', ' ')}",
                "state": result["state"],
                "detail": (
                    f"Document {doc.get('document_number')}."
                    if doc.get("document_number")
                    else "Document recorded without a number."
                ),
                "source": f"compliance_documents:{doc.get('id')}",
                "expiry_date": doc.get("expiry_date"),
                "days_until_expiry": result["days_until_expiry"],
            }
        )
    return items

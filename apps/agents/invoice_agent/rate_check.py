"""Rate verification (v0.6.1): compare an invoice to its rate confirmation.

Pure-function mirror of `apps/api/src/services/invoiceRateVerification.ts`
(`compareInvoiceToRate`). Same rules, same discrepancy types:

- Line haul, fuel surcharge and accessorial sums must equal the rate
  confirmation (mismatch = error).
- The invoice total must equal the rate-confirmation total plus any
  *verified* deductions (a proven deduction legitimately lowers what the
  customer owes; an unproven one does not explain a difference).
- Every extra charge (a positive accessorial item beyond the amount
  the rate confirmation itself covers) and every deduction (a negative
  item) needs a supporting document matched to the load; without one it
  is flagged unverified (warning), even when the totals happen to match.
  The rate confirmation covers accessorials up to its agreed total.
"""

from __future__ import annotations


def compare_invoice_to_rate(items, rate_con, verified_document_ids):
    """Compare invoice line items to a rate confirmation.

    items: list of dicts with description, category, amount_cents,
        supporting_document_id (or None).
    rate_con: dict with line_haul_cents, fuel_surcharge_cents,
        accessorial_cents, total_rate_cents.
    verified_document_ids: set of document ids matched to the load.

    Returns {"comparison": {...}, "discrepancies": [...]}.
    """
    line_haul = sum(i["amount_cents"] for i in items if i["category"] == "line_haul")
    fuel = sum(i["amount_cents"] for i in items if i["category"] == "fuel_surcharge")
    positives = [
        i
        for i in items
        if i["category"] not in ("line_haul", "fuel_surcharge") and i["amount_cents"] >= 0
    ]
    accessorial = sum(i["amount_cents"] for i in positives)
    deductions = [i for i in items if i["amount_cents"] < 0]
    total = sum(i["amount_cents"] for i in items)

    def _has_proof(item):
        doc = item.get("supporting_document_id")
        return bool(doc) and doc in verified_document_ids

    # The rate confirmation itself covers accessorials up to its agreed
    # accessorial total: an item is verified when it has a supporting
    # document matched to the load, or when the running accessorial total
    # including it stays within the agreed amount. Only the excess needs
    # proof. A deduction is never covered by the rate confirmation.
    running = 0
    extra_charges = []
    for i in positives:
        running += i["amount_cents"]
        extra_charges.append(
            {
                "description": i["description"],
                "amount_cents": i["amount_cents"],
                "verified": _has_proof(i) or running <= rate_con["accessorial_cents"],
            }
        )
    deduction_rows = [
        {
            "description": i["description"],
            "amount_cents": i["amount_cents"],
            "verified": _has_proof(i),
        }
        for i in deductions
    ]
    verified_deductions = sum(d["amount_cents"] for d in deduction_rows if d["verified"])
    expected_total = rate_con["total_rate_cents"] + verified_deductions

    comparison = {
        "line_haul": {
            "expected_cents": rate_con["line_haul_cents"],
            "actual_cents": line_haul,
        },
        "fuel_surcharge": {
            "expected_cents": rate_con["fuel_surcharge_cents"],
            "actual_cents": fuel,
        },
        "accessorial": {
            "expected_cents": rate_con["accessorial_cents"],
            "actual_cents": accessorial,
        },
        "total": {
            "expected_cents": expected_total,
            "actual_cents": total,
            "rate_confirmation_total_cents": rate_con["total_rate_cents"],
        },
        "extra_charges": extra_charges,
        "deductions": deduction_rows,
    }

    discrepancies = []
    if line_haul != rate_con["line_haul_cents"]:
        discrepancies.append(
            {
                "type": "line_haul_mismatch",
                "severity": "error",
                "field": "line_haul_cents",
                "expected_cents": rate_con["line_haul_cents"],
                "actual_cents": line_haul,
                "detail": {},
            }
        )
    if fuel != rate_con["fuel_surcharge_cents"]:
        discrepancies.append(
            {
                "type": "fuel_surcharge_mismatch",
                "severity": "error",
                "field": "fuel_surcharge_cents",
                "expected_cents": rate_con["fuel_surcharge_cents"],
                "actual_cents": fuel,
                "detail": {},
            }
        )
    if accessorial != rate_con["accessorial_cents"]:
        discrepancies.append(
            {
                "type": "accessorial_mismatch",
                "severity": "error",
                "field": "accessorial_cents",
                "expected_cents": rate_con["accessorial_cents"],
                "actual_cents": accessorial,
                "detail": {},
            }
        )
    if total != expected_total:
        discrepancies.append(
            {
                "type": "total_mismatch",
                "severity": "error",
                "field": "total_cents",
                "expected_cents": expected_total,
                "actual_cents": total,
                "detail": {"rate_confirmation_total_cents": rate_con["total_rate_cents"]},
            }
        )
    for charge in extra_charges:
        if not charge["verified"]:
            discrepancies.append(
                {
                    "type": "extra_charge_unverified",
                    "severity": "warning",
                    "field": None,
                    "expected_cents": None,
                    "actual_cents": charge["amount_cents"],
                    "detail": {"description": charge["description"]},
                }
            )
    for deduction in deduction_rows:
        if not deduction["verified"]:
            discrepancies.append(
                {
                    "type": "deduction_unverified",
                    "severity": "warning",
                    "field": None,
                    "expected_cents": None,
                    "actual_cents": deduction["amount_cents"],
                    "detail": {"description": deduction["description"]},
                }
            )
    return {"comparison": comparison, "discrepancies": discrepancies}

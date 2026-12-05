"""Supporting document validation (v0.6.2): is the invoice packet complete?

Pure-function mirror of `apps/api/src/services/invoiceReadiness.ts`
(`evaluateReadiness`). Same rules, same gap types:

- a signed POD, or a signed BOL serving as the POD;
- a BOL;
- proof for every claimed accessorial charge beyond what the rate
  confirmation covers (the caller passes the unverified charges from
  the rate comparison);
- a rate verification that exists and has no open discrepancies;
- the billing information needed to send the invoice.

Error gaps block submission; warnings do not.
"""

from __future__ import annotations


def evaluate_readiness(
    pod_satisfied,
    pod_document_ids,
    bol_satisfied,
    bol_document_ids,
    rate_check_status,
    open_rate_discrepancies,
    unverified_charges,
    receipts_checked,
    has_billing_target,
    has_billing_email,
):
    """Evaluate packet completeness.

    Returns {"checks": {...}, "gaps": [...], "status": "ready"|"blocked"}.
    """
    rate_verified = rate_check_status == "match" or (
        rate_check_status == "mismatch" and open_rate_discrepancies == 0
    )
    checks = {
        "pod": {"satisfied": pod_satisfied, "document_ids": pod_document_ids},
        "bol": {"satisfied": bol_satisfied, "document_ids": bol_document_ids},
        "receipts": {
            "checked": receipts_checked,
            "unverified_charges": unverified_charges,
        },
        "rate": {
            "verified": rate_verified,
            "status": rate_check_status,
            "open_discrepancies": open_rate_discrepancies,
        },
        "billing": {
            "has_target": has_billing_target,
            "has_billing_email": has_billing_email,
        },
    }
    gaps = []
    if not pod_satisfied:
        gaps.append(
            {
                "type": "missing_pod",
                "severity": "error",
                "detail": {"message": "No signed POD matched to this load"},
            }
        )
    if not bol_satisfied:
        gaps.append(
            {
                "type": "missing_bol",
                "severity": "error",
                "detail": {"message": "No BOL matched to this load"},
            }
        )
    if not rate_verified:
        if rate_check_status is None:
            message = "No rate verification has been run for this invoice"
        else:
            message = (
                f"Rate verification is {rate_check_status} with "
                f"{open_rate_discrepancies} open discrepanc(ies)"
            )
        gaps.append(
            {
                "type": "rate_unverified",
                "severity": "error",
                "detail": {
                    "message": message,
                    "open_discrepancies": open_rate_discrepancies,
                },
            }
        )
    for charge in unverified_charges:
        gaps.append(
            {
                "type": "missing_receipt",
                "severity": "error",
                "detail": {
                    "message": f'No supporting document matched for "{charge["description"]}"',
                    "description": charge["description"],
                    "amount_cents": charge["amount_cents"],
                },
            }
        )
    if not has_billing_target:
        gaps.append(
            {
                "type": "missing_information",
                "severity": "error",
                "detail": {
                    "message": "The invoice has no broker or customer to bill",
                    "field": "broker_id/customer_id",
                },
            }
        )
    if not has_billing_email:
        gaps.append(
            {
                "type": "missing_information",
                "severity": "warning",
                "detail": {
                    "message": (
                        "The rate confirmation has no billing email; email submission will need one"
                    ),
                    "field": "billing_email",
                },
            }
        )
    status = "blocked" if any(g["severity"] == "error" for g in gaps) else "ready"
    return {"checks": checks, "gaps": gaps, "status": status}

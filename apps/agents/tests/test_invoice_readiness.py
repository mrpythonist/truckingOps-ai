"""Invoice readiness tests (v0.6.2).

Pure-function tests for the Python mirror of the TypeScript readiness
service. No database or LLM call is involved.
"""

from invoice_agent.readiness import evaluate_readiness


def _ready(**overrides):
    args = {
        "pod_satisfied": True,
        "pod_document_ids": ["pod-1"],
        "bol_satisfied": True,
        "bol_document_ids": ["bol-1"],
        "rate_check_status": "match",
        "open_rate_discrepancies": 0,
        "unverified_charges": [],
        "receipts_checked": True,
        "has_billing_target": True,
        "has_billing_email": True,
    }
    args.update(overrides)
    return evaluate_readiness(**args)


def _types(result):
    return sorted(g["type"] for g in result["gaps"])


def test_ready_when_packet_complete():
    result = _ready()
    assert result["status"] == "ready"
    assert result["gaps"] == []


def test_missing_pod_blocks():
    result = _ready(pod_satisfied=False, pod_document_ids=[])
    assert result["status"] == "blocked"
    assert _types(result) == ["missing_pod"]
    assert result["gaps"][0]["severity"] == "error"


def test_missing_bol_blocks():
    result = _ready(bol_satisfied=False, bol_document_ids=[])
    assert result["status"] == "blocked"
    assert _types(result) == ["missing_bol"]


def test_no_rate_check_blocks():
    result = _ready(rate_check_status=None, receipts_checked=False)
    assert result["status"] == "blocked"
    assert _types(result) == ["rate_unverified"]


def test_mismatch_with_open_discrepancies_blocks():
    result = _ready(rate_check_status="mismatch", open_rate_discrepancies=2)
    assert result["status"] == "blocked"
    assert _types(result) == ["rate_unverified"]


def test_mismatch_with_all_discrepancies_decided_is_ready():
    result = _ready(rate_check_status="mismatch", open_rate_discrepancies=0)
    assert result["status"] == "ready"
    assert result["gaps"] == []


def test_unverified_charge_is_missing_receipt():
    result = _ready(unverified_charges=[{"description": "Detention (2h)", "amount_cents": 15000}])
    assert result["status"] == "blocked"
    assert _types(result) == ["missing_receipt"]


def test_missing_billing_email_is_warning_only():
    result = _ready(has_billing_email=False)
    assert result["status"] == "ready"
    assert _types(result) == ["missing_information"]
    assert result["gaps"][0]["severity"] == "warning"


def test_no_billing_target_blocks():
    result = _ready(has_billing_target=False)
    assert result["status"] == "blocked"
    assert _types(result) == ["missing_information"]
    assert result["gaps"][0]["severity"] == "error"

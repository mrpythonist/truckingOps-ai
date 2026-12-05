"""Invoice rate-check tests (v0.6.1).

Pure-function tests for the Python mirror of the TypeScript rate
verification service. Same scenarios as the API tests, no database
or LLM call is involved.
"""

from invoice_agent.rate_check import compare_invoice_to_rate

RATE_CON = {
    "line_haul_cents": 245000,
    "fuel_surcharge_cents": 15000,
    "accessorial_cents": 10000,
    "total_rate_cents": 270000,
}

BASE_ITEMS = [
    {
        "description": "Line haul",
        "category": "line_haul",
        "amount_cents": 245000,
        "supporting_document_id": None,
    },
    {
        "description": "Fuel surcharge",
        "category": "fuel_surcharge",
        "amount_cents": 15000,
        "supporting_document_id": None,
    },
    {
        "description": "Accessorial charges",
        "category": "other",
        "amount_cents": 10000,
        "supporting_document_id": None,
    },
]


def _types(result):
    return sorted(d["type"] for d in result["discrepancies"])


def test_match_on_clean_invoice():
    result = compare_invoice_to_rate(BASE_ITEMS, RATE_CON, set())
    assert result["discrepancies"] == []
    assert result["comparison"]["total"] == {
        "expected_cents": 270000,
        "actual_cents": 270000,
        "rate_confirmation_total_cents": 270000,
    }


def test_line_haul_mismatch_and_total():
    items = [
        {**BASE_ITEMS[0], "amount_cents": 240000},
        BASE_ITEMS[1],
        BASE_ITEMS[2],
    ]
    result = compare_invoice_to_rate(items, RATE_CON, set())
    assert _types(result) == ["line_haul_mismatch", "total_mismatch"]
    lh = next(d for d in result["discrepancies"] if d["type"] == "line_haul_mismatch")
    assert lh["expected_cents"] == 245000
    assert lh["actual_cents"] == 240000
    assert lh["severity"] == "error"


def test_extra_charge_unverified_without_proof():
    items = BASE_ITEMS + [
        {
            "description": "Detention (2h)",
            "category": "detention",
            "amount_cents": 15000,
            "supporting_document_id": None,
        }
    ]
    result = compare_invoice_to_rate(items, RATE_CON, set())
    assert _types(result) == [
        "accessorial_mismatch",
        "extra_charge_unverified",
        "total_mismatch",
    ]


def test_extra_charge_verified_with_matched_document():
    doc = "doc-1"
    items = BASE_ITEMS + [
        {
            "description": "Detention (2h)",
            "category": "detention",
            "amount_cents": 15000,
            "supporting_document_id": doc,
        }
    ]
    result = compare_invoice_to_rate(items, RATE_CON, {doc})
    assert _types(result) == ["accessorial_mismatch", "total_mismatch"]


def test_unproven_deduction_flagged_and_total_unexplained():
    items = BASE_ITEMS + [
        {
            "description": "Late delivery deduction",
            "category": "other",
            "amount_cents": -5000,
            "supporting_document_id": None,
        }
    ]
    result = compare_invoice_to_rate(items, RATE_CON, set())
    assert _types(result) == ["deduction_unverified", "total_mismatch"]


def test_proven_deduction_explains_lower_total():
    doc = "doc-2"
    items = BASE_ITEMS + [
        {
            "description": "Late delivery deduction",
            "category": "other",
            "amount_cents": -5000,
            "supporting_document_id": doc,
        }
    ]
    result = compare_invoice_to_rate(items, RATE_CON, {doc})
    assert result["discrepancies"] == []
    assert result["comparison"]["total"]["expected_cents"] == 265000
    assert result["comparison"]["total"]["actual_cents"] == 265000


def test_rate_con_covers_accessorials_up_to_agreed_total():
    # Two accessorial items inside the agreed 10000 need no proof.
    items = [
        BASE_ITEMS[0],
        BASE_ITEMS[1],
        {
            "description": "Lumper",
            "category": "lumper",
            "amount_cents": 8000,
            "supporting_document_id": None,
        },
        {
            "description": "Scale ticket",
            "category": "other",
            "amount_cents": 2000,
            "supporting_document_id": None,
        },
    ]
    result = compare_invoice_to_rate(items, RATE_CON, set())
    assert result["discrepancies"] == []

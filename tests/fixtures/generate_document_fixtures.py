"""Generate synthetic document fixtures for Phase 4 (v0.5.1+).

Clearly-labelled synthetic documents for development and tests only.
No fixture is a real customer document. Run: python3 generate_document_fixtures.py
Outputs: <name>.pdf / .txt in this directory, plus documents-expected.json
(expected classification per fixture, used by the classification tests
and the v0.5.5 accuracy measurement). Multi-page and OCR-image variants
are for the v0.5.5 quality battery.
"""

from __future__ import annotations

import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))


def build_minimal_pdf(lines: list[str]) -> bytes:
    """Minimal single-page PDF with uncompressed text (same approach as
    generate_rate_con_fixtures.py and pdfUtil.ts)."""

    def escape(s: str) -> str:
        return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    content_lines = [
        f"BT /F1 11 Tf 56 {740 - i * 16} Td ({escape(line)}) Tj ET"
        for i, line in enumerate(lines)
    ]
    content = "\n".join(content_lines).encode("utf-8")
    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        b"5 0 obj\n<< /Length " + str(len(content)).encode() + b" >>\nstream\n"
        + content + b"\nendstream\nendobj\n",
    ]
    pdf = b"%PDF-1.4\n"
    offsets = []
    for obj in objects:
        offsets.append(len(pdf))
        pdf += obj
    xref_at = len(pdf)
    xref = "xref\n0 6\n0000000000 65535 f \n"
    for offset in offsets:
        xref += f"{offset:010d} 00000 n \n"
    xref += f"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n"
    return pdf + xref.encode("utf-8")


def build_multi_page_pdf(pages: list[list[str]]) -> bytes:
    """Minimal multi-page PDF: one page object + content stream per page."""

    def escape(s: str) -> str:
        return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    # Objects: 1 Catalog, 2 Pages, 3 Font, then per page: Page + Contents.
    kids = []
    objects: list[bytes] = []
    next_obj = 4
    for page_lines in pages:
        page_obj = next_obj
        content_obj = next_obj + 1
        kids.append(f"{page_obj} 0 R")
        content_lines = [
            f"BT /F1 11 Tf 56 {740 - i * 16} Td ({escape(line)}) Tj ET"
            for i, line in enumerate(page_lines)
        ]
        content = "\n".join(content_lines).encode("utf-8")
        objects.append(
            f"{page_obj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {content_obj} 0 R >>\nendobj\n".encode()
        )
        objects.append(
            f"{content_obj} 0 obj\n<< /Length {len(content)} >>\nstream\n".encode()
            + content + b"\nendstream\nendobj\n"
        )
        next_obj += 2
    header = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        ("2 0 obj\n<< /Type /Pages /Kids [" + " ".join(kids) + f"] /Count {len(pages)} >>\nendobj\n").encode(),
        b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    all_objects = header + objects
    pdf = b"%PDF-1.4\n"
    offsets = []
    for obj in all_objects:
        offsets.append(len(pdf))
        pdf += obj
    xref_at = len(pdf)
    count = len(all_objects) + 1
    xref = f"xref\n0 {count}\n0000000000 65535 f \n"
    for offset in offsets:
        xref += f"{offset:010d} 00000 n \n"
    xref += f"trailer\n<< /Size {count} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n"
    return pdf + xref.encode("utf-8")


FIXTURES: dict[str, list[str]] = {
    "bol-1": [
        "BILL OF LADING (SYNTHETIC TEST FIXTURE)",
        "Shipper: Dallas Warehouse Co, Dallas, TX",
        "Consignee: Atlanta Retail Group, Atlanta, GA",
        "Load Number: RC-12345",
        "BOL Number: BOL-77881",
        "Pieces: 22",
        "Commodity: Paper products",
        "Weight: 42000 lbs",
        "Trailer: TRL-104",
        "Seal #: S-99213",
        "Freight Charges: $2,600.00",
        "Shipper Signature: ____________________",
        "Pickup: Dallas, TX on 2026-12-10",
        "Delivery: Atlanta, GA on 2026-12-12",
    ],
    "pod-1": [
        "PROOF OF DELIVERY (SYNTHETIC TEST FIXTURE)",
        "BOL Number: BOL-77881",
        "Load Number: RC-12345",
        "Delivered on: 2026-12-12 at 14:00",
        "Delivered to: Atlanta Retail Group, Atlanta, GA",
        "Received by: J. Martinez",
        "Receiver Signature: J. Martinez",
        "Condition: Good, no damage noted",
        "Pieces received: 22",
    ],
    "invoice-1": [
        "INVOICE (SYNTHETIC TEST FIXTURE)",
        "Invoice #: INV-2026-441",
        "Invoice Date: 2026-12-13",
        "Bill To: ACME Freight Brokers LLC",
        "Load Number: RC-12345",
        "Amount Due: $2,600.00",
        "Line Haul: $2,450.00",
        "Fuel Surcharge: $150.00",
        "Payment Terms: Net 30",
        "Remit payment to: TruckingOps Carrier LLC",
    ],
    "lumper-1": [
        "LUMPER RECEIPT (SYNTHETIC TEST FIXTURE)",
        "Lumper Fee: $85.00",
        "Unloading services at Atlanta Retail Group",
        "Load Number: RC-12345",
        "Date: 2026-12-12",
        "Paid by: Driver (cash)",
        "Receipt #: LMP-5521",
    ],
    "scale-1": [
        "SCALE TICKET (SYNTHETIC TEST FIXTURE)",
        "Certified Scale: Dallas Weigh Station #4",
        "Gross Weight: 78,000 lbs",
        "Tare Weight: 36,000 lbs",
        "Net Weight: 42,000 lbs",
        "Load Number: RC-12345",
        "Weighmaster: R. Cole",
        "Date: 2026-12-10",
    ],
    "detention-1": [
        "DETENTION APPROVAL (SYNTHETIC TEST FIXTURE)",
        "Detention Pay: $150.00",
        "Waiting Time: 3 hours",
        "Load Number: RC-12345",
        "Approved by: ACME Freight Brokers LLC",
        "Date: 2026-12-12",
    ],
    "unknown-1": [
        "Dear valued customer, (SYNTHETIC TEST FIXTURE)",
        "Thank you for your business this quarter.",
        "Our office hours are Monday to Friday, 9am to 5pm.",
        "Please call us with any questions about your account.",
        "Best regards, The Support Team",
    ],
    "bol-partial": [
        "BILL OF LADING (SYNTHETIC TEST FIXTURE) - Page 1 of 2",
        "Shipper: Dallas Warehouse Co, Dallas, TX",
        "Consignee: Atlanta Retail Group, Atlanta, GA",
        "Load Number: RC-12345",
        "BOL Number: BOL-77884",
        "Pieces: 22",
        "Commodity: Paper products",
        "Weight: 42000 lbs",
        "Trailer: TRL-104",
        "Seal #: S-99216",
        "Freight Charges: $2,600.00",
        "Shipper Signature: ____________________",
    ],
    "bol-signed-pod": [
        "BILL OF LADING (SYNTHETIC TEST FIXTURE)",
        "Shipper: Dallas Warehouse Co, Dallas, TX",
        "Consignee: Atlanta Retail Group, Atlanta, GA",
        "Load Number: RC-12345",
        "BOL Number: BOL-77882",
        "Pieces: 18",
        "Commodity: Auto parts",
        "Weight: 38000 lbs",
        "Seal #: S-99214",
        "PROOF OF DELIVERY",
        "Delivered on: 2026-12-12 at 16:00",
        "Received by: A. Chen",
        "Receiver Signature: A. Chen",
        "Condition: Good",
    ],
    # v0.5.5 quality battery: incorrect documents (validation must flag
    # them needs_review, never silently correct them) and a non-trucking
    # document (must stay unknown, never forced into a type).
    "invoice-wrong-total": [
        "INVOICE (SYNTHETIC TEST FIXTURE)",
        "Invoice #: INV-2026-442",
        "Invoice Date: 2026-12-13",
        "Bill To: ACME Freight Brokers LLC",
        "Load Number: RC-12345",
        "Amount Due: $2,700.00",
        "Line Haul: $2,450.00",
        "Fuel Surcharge: $150.00",
        "Payment Terms: Net 30",
        "Remit payment to: TruckingOps Carrier LLC",
    ],
    "scale-mismatch": [
        "SCALE TICKET (SYNTHETIC TEST FIXTURE)",
        "Certified Scale: Dallas Weigh Station #4",
        "Gross Weight: 78,000 lbs",
        "Tare Weight: 36,000 lbs",
        "Net Weight: 43,000 lbs",
        "Load Number: RC-12345",
        "Weighmaster: R. Cole",
        "Date: 2026-12-10",
    ],
    "pod-unsigned": [
        "PROOF OF DELIVERY (SYNTHETIC TEST FIXTURE)",
        "BOL Number: BOL-77885",
        "Load Number: RC-12345",
        "Delivered on: 2026-12-12 at 14:00",
        "Delivered to: Atlanta Retail Group, Atlanta, GA",
        "Received by: ____________________",
        "Receiver Signature: ____________________",
        "Condition: Good, no damage noted",
        "Pieces received: 22",
    ],
    "receipt-nontucking": [
        "SUNNY SIDE CAFE (SYNTHETIC TEST FIXTURE)",
        "123 Main Street, Springfield",
        "Table 4 - 2 guests",
        "2x Pancakes $18.00",
        "1x Coffee $4.50",
        "1x Orange Juice $3.75",
        "Subtotal: $26.25",
        "Tax: $2.10",
        "Total: $28.35",
        "Thank you, come again!",
    ],
}

MULTI_PAGE: dict[str, list[list[str]]] = {
    "bol-multipage": [
        [
            "BILL OF LADING (SYNTHETIC TEST FIXTURE) - Page 1 of 2",
            "Shipper: Dallas Warehouse Co, Dallas, TX",
            "Consignee: Atlanta Retail Group, Atlanta, GA",
            "Load Number: RC-12345",
            "BOL Number: BOL-77883",
            "Pieces: 22",
            "Commodity: Paper products",
        ],
        [
            "BILL OF LADING (SYNTHETIC TEST FIXTURE) - Page 2 of 2",
            "Weight: 42000 lbs",
            "Trailer: TRL-104",
            "Seal #: S-99215",
            "Freight Charges: $2,600.00",
            "Shipper Signature: ____________________",
        ],
    ],
    # v0.5.5: fields split across three pages (pickup on page 1, delivery
    # on page 3). The extractor reads the whole document, so the outcome
    # is valid; a page-at-a-time reader would miss the delivery stop.
    "bol-3page": [
        [
            "BILL OF LADING (SYNTHETIC TEST FIXTURE) - Page 1 of 3",
            "Shipper: Dallas Warehouse Co, Dallas, TX",
            "Consignee: Atlanta Retail Group, Atlanta, GA",
            "Load Number: RC-12345",
            "BOL Number: BOL-77886",
            "Pieces: 22",
            "Commodity: Paper products",
            "Pickup: Dallas, TX on 2026-12-10",
        ],
        [
            "BILL OF LADING (SYNTHETIC TEST FIXTURE) - Page 2 of 3",
            "Weight: 42000 lbs",
            "Trailer: TRL-104",
            "Seal #: S-99217",
            "Freight Charges: $2,600.00",
            "Shipper Signature: ____________________",
        ],
        [
            "BILL OF LADING (SYNTHETIC TEST FIXTURE) - Page 3 of 3",
            "Delivery: Atlanta, GA on 2026-12-12",
            "Notes: Deliver to dock 7, call on arrival.",
        ],
    ],
}

# Expected classification per fixture (used by classification tests and
# the v0.5.5 measurement). min_confidence is the floor the rules must clear.
# Expected extraction per fixture (v0.5.2): the exact fields the rules
# extractors must return, plus the validation outcome. `null` means the
# field must be absent (left null, never guessed). bol-signed-pod and
# bol-multipage have no pickup/delivery stop lines, so they are
# needs_review for the missing dates, not valid.
EXPECTED: dict[str, dict[str, object]] = {
    "bol-1": {
        "type": "bol", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "bol_number": "BOL-77881", "shipper_name": "Dallas Warehouse Co",
            "consignee_name": "Atlanta Retail Group", "load_number": "RC-12345",
            "pickup_city": "Dallas", "pickup_state": "TX", "pickup_date": "2026-12-10",
            "delivery_city": "Atlanta", "delivery_state": "GA", "delivery_date": "2026-12-12",
            "commodity": "Paper products", "weight_lbs": 42000, "pieces": 22,
            "trailer_number": "TRL-104", "seal_number": "S-99213",
            "freight_charges_cents": 260000, "shipper_signature_present": False,
        },
    },
    "pod-1": {
        "type": "pod", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "bol_number": "BOL-77881", "load_number": "RC-12345",
            "delivery_city": "Atlanta", "delivery_state": "GA",
            "delivery_date": "2026-12-12", "delivery_time": "14:00",
            "receiver_name": "J. Martinez", "signature_present": True,
            "condition": "Good, no damage noted", "pieces_received": 22,
        },
    },
    "invoice-1": {
        "type": "invoice", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "invoice_number": "INV-2026-441", "invoice_date": "2026-12-13",
            "bill_to": "ACME Freight Brokers LLC", "load_number": "RC-12345",
            "amount_due_cents": 260000, "line_haul_cents": 245000,
            "fuel_surcharge_cents": 15000, "payment_terms_days": 30,
            "remit_to": "TruckingOps Carrier LLC",
        },
    },
    "lumper-1": {
        "type": "lumper_receipt", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "receipt_number": "LMP-5521", "load_number": "RC-12345",
            "amount_cents": 8500, "date": "2026-12-12",
            "location": "Atlanta Retail Group", "paid_by": "Driver (cash)",
        },
    },
    "scale-1": {
        "type": "scale_ticket", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "ticket_number": None, "gross_weight_lbs": 78000,
            "tare_weight_lbs": 36000, "net_weight_lbs": 42000,
            "load_number": "RC-12345", "date": "2026-12-10",
            "weighmaster": "R. Cole", "location": "Dallas Weigh Station #4",
        },
    },
    "detention-1": {
        "type": "detention_approval", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "load_number": "RC-12345", "amount_cents": 15000,
            "waiting_hours": 3, "approved_by": "ACME Freight Brokers LLC",
            "date": "2026-12-12",
        },
    },
    "unknown-1": {"type": "unknown", "min_confidence": 0.5},
    "bol-signed-pod": {
        "type": "bol", "min_confidence": 0.5, "secondary": ["pod"],
        "expected_outcome": "needs_review", "expected_pages": 1,
        "expected_extraction": {
            "bol_number": "BOL-77882", "shipper_name": "Dallas Warehouse Co",
            "consignee_name": "Atlanta Retail Group", "load_number": "RC-12345",
            "pickup_city": None, "pickup_state": None, "pickup_date": None,
            "delivery_city": None, "delivery_state": None, "delivery_date": None,
            "commodity": "Auto parts", "weight_lbs": 38000, "pieces": 18,
            "trailer_number": None, "seal_number": "S-99214",
            "freight_charges_cents": None, "shipper_signature_present": False,
        },
    },
    "bol-partial": {
        "type": "bol", "min_confidence": 0.5,
        "expected_outcome": "needs_review", "expected_pages": 1,
        "expected_extraction": {
            "bol_number": "BOL-77884", "shipper_name": "Dallas Warehouse Co",
            "consignee_name": "Atlanta Retail Group", "load_number": "RC-12345",
            "pickup_city": None, "pickup_state": None, "pickup_date": None,
            "delivery_city": None, "delivery_state": None, "delivery_date": None,
            "commodity": "Paper products", "weight_lbs": 42000, "pieces": 22,
            "trailer_number": "TRL-104", "seal_number": "S-99216",
            "freight_charges_cents": 260000, "shipper_signature_present": False,
        },
    },
    "bol-multipage": {
        "type": "bol", "min_confidence": 0.5,
        "expected_outcome": "needs_review", "expected_pages": 2,
        "expected_extraction": {
            "bol_number": "BOL-77883", "shipper_name": "Dallas Warehouse Co",
            "consignee_name": "Atlanta Retail Group", "load_number": "RC-12345",
            "pickup_city": None, "pickup_state": None, "pickup_date": None,
            "delivery_city": None, "delivery_state": None, "delivery_date": None,
            "commodity": "Paper products", "weight_lbs": 42000, "pieces": 22,
            "trailer_number": "TRL-104", "seal_number": "S-99215",
            "freight_charges_cents": 260000, "shipper_signature_present": False,
        },
    },
    "receipt-nontucking": {"type": "unknown", "min_confidence": 0.5},
    "invoice-wrong-total": {
        "type": "invoice", "min_confidence": 0.5,
        "expected_outcome": "needs_review", "expected_pages": 1,
        "expected_extraction": {
            "invoice_number": "INV-2026-442", "invoice_date": "2026-12-13",
            "bill_to": "ACME Freight Brokers LLC", "load_number": "RC-12345",
            "amount_due_cents": 270000, "line_haul_cents": 245000,
            "fuel_surcharge_cents": 15000, "payment_terms_days": 30,
            "remit_to": "TruckingOps Carrier LLC",
        },
    },
    "scale-mismatch": {
        "type": "scale_ticket", "min_confidence": 0.5,
        "expected_outcome": "needs_review", "expected_pages": 1,
        "expected_extraction": {
            "ticket_number": None, "gross_weight_lbs": 78000,
            "tare_weight_lbs": 36000, "net_weight_lbs": 43000,
            "load_number": "RC-12345", "date": "2026-12-10",
            "weighmaster": "R. Cole", "location": "Dallas Weigh Station #4",
        },
    },
    "pod-unsigned": {
        "type": "pod", "min_confidence": 0.5,
        "expected_outcome": "needs_review", "expected_pages": 1,
        "expected_extraction": {
            "bol_number": "BOL-77885", "load_number": "RC-12345",
            "delivery_city": "Atlanta", "delivery_state": "GA",
            "delivery_date": "2026-12-12", "delivery_time": "14:00",
            "receiver_name": None, "signature_present": False,
            "condition": "Good, no damage noted", "pieces_received": 22,
        },
    },
    "bol-3page": {
        "type": "bol", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 3,
        "expected_extraction": {
            "bol_number": "BOL-77886", "shipper_name": "Dallas Warehouse Co",
            "consignee_name": "Atlanta Retail Group", "load_number": "RC-12345",
            "pickup_city": "Dallas", "pickup_state": "TX", "pickup_date": "2026-12-10",
            "delivery_city": "Atlanta", "delivery_state": "GA", "delivery_date": "2026-12-12",
            "commodity": "Paper products", "weight_lbs": 42000, "pieces": 22,
            "trailer_number": "TRL-104", "seal_number": "S-99217",
            "freight_charges_cents": 260000, "shipper_signature_present": False,
        },
    },
    # Image variants of pod-1 / bol-1: same expected fields as the clean
    # text versions. The v0.5.5 measurement records the real OCR accuracy
    # for each; the low-resolution and noisy renders are expected to lose
    # fields (outcome set from the measured result, not assumed).
    "pod-image": {
        "type": "pod", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "bol_number": "BOL-77881", "load_number": "RC-12345",
            "delivery_city": "Atlanta", "delivery_state": "GA",
            "delivery_date": "2026-12-12", "delivery_time": "14:00",
            "receiver_name": "J. Martinez", "signature_present": True,
            "condition": "Good, no damage noted", "pieces_received": 22,
        },
    },
    "pod-lowres": {
        "type": "pod", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "bol_number": "BOL-77881", "load_number": "RC-12345",
            "delivery_city": "Atlanta", "delivery_state": "GA",
            "delivery_date": "2026-12-12", "delivery_time": "14:00",
            "receiver_name": "J. Martinez", "signature_present": True,
            "condition": "Good, no damage noted", "pieces_received": 22,
        },
    },
    "pod-noisy": {
        "type": "pod", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "bol_number": "BOL-77881", "load_number": "RC-12345",
            "delivery_city": "Atlanta", "delivery_state": "GA",
            "delivery_date": "2026-12-12", "delivery_time": "14:00",
            "receiver_name": "J. Martinez", "signature_present": True,
            "condition": "Good, no damage noted", "pieces_received": 22,
        },
    },
    "bol-scanned": {
        "type": "bol", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "bol_number": "BOL-77881", "shipper_name": "Dallas Warehouse Co",
            "consignee_name": "Atlanta Retail Group", "load_number": "RC-12345",
            "pickup_city": "Dallas", "pickup_state": "TX", "pickup_date": "2026-12-10",
            "delivery_city": "Atlanta", "delivery_state": "GA", "delivery_date": "2026-12-12",
            "commodity": "Paper products", "weight_lbs": 42000, "pieces": 22,
            "trailer_number": "TRL-104", "seal_number": "S-99213",
            "freight_charges_cents": 260000, "shipper_signature_present": False,
        },
    },
    "rc-1": {
        "type": "rate_confirmation", "min_confidence": 0.5,
        "expected_outcome": "valid", "expected_pages": 1,
        "expected_extraction": {
            "broker_name": "ACME Freight Brokers LLC", "load_number": "RC-12345",
            "pickup_city": "Dallas", "pickup_state": "TX", "pickup_date": "2026-12-10",
            "delivery_city": "Atlanta", "delivery_state": "GA", "delivery_date": "2026-12-12",
            "total_rate_cents": 260000,
        },
    },
}


def main() -> None:
    for name, lines in FIXTURES.items():
        pdf = build_minimal_pdf(lines)
        with open(os.path.join(HERE, f"{name}.pdf"), "wb") as f:
            f.write(pdf)
        with open(os.path.join(HERE, f"{name}.txt"), "w") as f:
            f.write("\n".join(lines) + "\n")
    for name, pages in MULTI_PAGE.items():
        pdf = build_multi_page_pdf(pages)
        with open(os.path.join(HERE, f"{name}.pdf"), "wb") as f:
            f.write(pdf)
        with open(os.path.join(HERE, f"{name}.txt"), "w") as f:
            f.write("\n".join("\n".join(p) for p in pages) + "\n")
    # OCR image: render pod-1 as a PNG with PIL. Use a real TrueType
    # font (DejaVu Sans, 28px) at generous line spacing: the default PIL
    # bitmap font OCRs too noisily for the extraction tests (v0.5.2).
    try:
        from PIL import Image, ImageDraw, ImageFont

        lines = FIXTURES["pod-1"]
        font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 28)
        img = Image.new("RGB", (1100, 40 + 40 * len(lines)), "white")
        draw = ImageDraw.Draw(img)
        for i, line in enumerate(lines):
            draw.text((20, 20 + i * 40), line, fill="black", font=font)
        img.save(os.path.join(HERE, "pod-image.png"))
        print("wrote pod-image.png")
        with open(os.path.join(HERE, "pod-image.txt"), "w") as f:
            f.write("\n".join(FIXTURES["pod-1"]) + "\n")
        # v0.5.5 image-quality variants of the same POD text.
        # Low resolution: 14px font on a small canvas (about half the
        # pixels of pod-image). Noisy: 28px with seeded gray speckles.
        small_font = ImageFont.truetype(
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 14
        )
        lowres = Image.new("RGB", (560, 20 + 20 * len(lines)), "white")
        low_draw = ImageDraw.Draw(lowres)
        for i, line in enumerate(lines):
            low_draw.text((10, 10 + i * 20), line, fill="black", font=small_font)
        lowres.save(os.path.join(HERE, "pod-lowres.png"))
        print("wrote pod-lowres.png")
        import random

        noisy = Image.new("RGB", (1100, 40 + 40 * len(lines)), "white")
        noisy_draw = ImageDraw.Draw(noisy)
        for i, line in enumerate(lines):
            noisy_draw.text((20, 20 + i * 40), line, fill="black", font=font)
        rng = random.Random(20261204)
        for _ in range(4000):
            x = rng.randrange(1100)
            y = rng.randrange(40 + 40 * len(lines))
            noisy.putpixel((x, y), (rng.randrange(90, 180),) * 3)
        noisy.save(os.path.join(HERE, "pod-noisy.png"))
        print("wrote pod-noisy.png")
        # Scanned BOL: the bol-1 text as an image-only PDF (no text
        # layer). pdftotext returns nothing for it, so the v0.5.5 OCR
        # fallback (pdftoppm + tesseract) has to read it.
        bol_img = Image.new("RGB", (1100, 40 + 40 * len(FIXTURES["bol-1"])), "white")
        bol_draw = ImageDraw.Draw(bol_img)
        for i, line in enumerate(FIXTURES["bol-1"]):
            bol_draw.text((20, 20 + i * 40), line, fill="black", font=font)
        bol_img.save(os.path.join(HERE, "bol-scanned.pdf"), "PDF", resolution=200.0)
        print("wrote bol-scanned.pdf")
        # .txt companions so the unit tests can run the rules over the
        # same text the images carry.
        for name in ("pod-lowres", "pod-noisy"):
            with open(os.path.join(HERE, f"{name}.txt"), "w") as f:
                f.write("\n".join(FIXTURES["pod-1"]) + "\n")
        with open(os.path.join(HERE, "bol-scanned.txt"), "w") as f:
            f.write("\n".join(FIXTURES["bol-1"]) + "\n")
    except (ImportError, OSError) as e:
        print(f"PIL/font unavailable; skipping pod-image.png ({e})")
    # Unreadable PDFs: a truncated file (pdftotext fails) and a valid but
    # blank page (pdftotext succeeds with no text). Both must fail
    # honestly with a 400, never with invented text.
    bol1 = build_minimal_pdf(FIXTURES["bol-1"])
    with open(os.path.join(HERE, "bol-corrupt.pdf"), "wb") as f:
        f.write(bol1[:-120])
    with open(os.path.join(HERE, "bol-blank.pdf"), "wb") as f:
        f.write(build_minimal_pdf([]))
    print("wrote bol-corrupt.pdf, bol-blank.pdf")
    with open(os.path.join(HERE, "documents-expected.json"), "w") as f:
        json.dump(EXPECTED, f, indent=2)
        f.write("\n")
    print(f"wrote {len(FIXTURES) + len(MULTI_PAGE)} fixtures + documents-expected.json")


if __name__ == "__main__":
    main()

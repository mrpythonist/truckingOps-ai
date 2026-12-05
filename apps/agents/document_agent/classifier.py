"""Document classification (v0.5.2).

Python mirror of apps/api/src/services/documentClassifier.ts. Keep the
two in sync: same weighted signals, same thresholds (at least 2 signals,
score >= 0.34, margin >= 0.05 over the runner-up), same unknown/other
rules. Confidence IS the fraction of the type's signals present — an
explainable number, not a model score. No LLM call is made.
"""

from __future__ import annotations

import re
from typing import Any

SIGNALS: dict[str, list[tuple[str, re.Pattern[str], int]]] = {
    "rate_confirmation": [
        ("rate confirmation title", re.compile(r"rate confirmation", re.I), 3),
        ("rate con shorthand", re.compile(r"rate con\b", re.I), 2),
        ("line haul", re.compile(r"line haul", re.I), 2),
        ("fuel surcharge", re.compile(r"fuel surcharge", re.I), 2),
        ("total rate", re.compile(r"total rate", re.I), 2),
        ("payment terms", re.compile(r"payment terms", re.I), 1),
        ("broker", re.compile(r"broker", re.I), 1),
    ],
    "bol": [
        ("bill of lading title", re.compile(r"bill of lading", re.I), 3),
        ("shipper", re.compile(r"shipper", re.I), 2),
        ("consignee", re.compile(r"consignee", re.I), 2),
        ("seal number", re.compile(r"seal\s*#?", re.I), 2),
        ("shipper signature", re.compile(r"shipper signature", re.I), 2),
        ("freight charges", re.compile(r"freight charges", re.I), 1),
        ("pieces", re.compile(r"pieces", re.I), 1),
    ],
    "pod": [
        ("proof of delivery title", re.compile(r"proof of delivery", re.I), 3),
        ("pod shorthand", re.compile(r"\bpod\b", re.I), 2),
        ("received by", re.compile(r"received by", re.I), 2),
        ("receiver signature", re.compile(r"receiver signature", re.I), 2),
        ("delivery signature", re.compile(r"delivery signature", re.I), 2),
        ("delivered on", re.compile(r"delivered on", re.I), 1),
        ("condition", re.compile(r"condition", re.I), 1),
    ],
    "invoice": [
        ("invoice title", re.compile(r"\binvoice\b", re.I), 3),
        ("invoice number", re.compile(r"invoice\s*#|invoice\s*(no|number)", re.I), 2),
        ("amount due", re.compile(r"amount due", re.I), 2),
        ("bill to", re.compile(r"bill to", re.I), 2),
        ("payment terms", re.compile(r"payment terms", re.I), 1),
        ("remit", re.compile(r"remit", re.I), 1),
        ("invoice date", re.compile(r"invoice date", re.I), 1),
    ],
    "lumper_receipt": [
        ("lumper", re.compile(r"lumper", re.I), 3),
        ("lumper fee", re.compile(r"lumper fee", re.I), 2),
        ("unloading", re.compile(r"unloading", re.I), 2),
        ("receipt", re.compile(r"receipt", re.I), 1),
        ("paid by", re.compile(r"paid by", re.I), 1),
    ],
    "scale_ticket": [
        ("scale ticket title", re.compile(r"scale ticket", re.I), 3),
        ("gross weight", re.compile(r"gross weight", re.I), 2),
        ("tare weight", re.compile(r"tare weight", re.I), 2),
        ("net weight", re.compile(r"net weight", re.I), 2),
        ("certified scale", re.compile(r"certified scale", re.I), 2),
        ("weighmaster", re.compile(r"weighmaster", re.I), 1),
    ],
    "detention_approval": [
        ("detention", re.compile(r"detention", re.I), 3),
        ("detention approval", re.compile(r"detention approval", re.I), 2),
        ("detention pay", re.compile(r"detention pay", re.I), 2),
        ("waiting time", re.compile(r"waiting time", re.I), 1),
    ],
}

MIN_SIGNALS = 2
MIN_SCORE = 0.34
MIN_MARGIN = 0.05

TRUCKING_HINTS = [
    re.compile(r"load\s*(#|number|no\.?)\s*:?\s*\S+", re.I),
    re.compile(r"\btruck\b", re.I),
    re.compile(r"\btrailer\b", re.I),
    re.compile(r"\bfreight\b", re.I),
    re.compile(r"\bcarrier\b", re.I),
    re.compile(r"\bshipment\b", re.I),
]


def _round3(n: float) -> float:
    return round(n * 1000) / 1000


def classify_document_text(text: str) -> dict[str, Any]:
    """Classify extracted document text. Returns the TS-shaped result:
    type, confidence, signals, scores, secondary_types."""
    scores: dict[str, float] = {}
    matched_counts: dict[str, int] = {}
    all_signals: list[dict[str, Any]] = []
    for doc_type, signals in SIGNALS.items():
        total_weight = sum(w for _, _, w in signals)
        matched_weight = 0
        matched_count = 0
        for label, pattern, weight in signals:
            if pattern.search(text):
                matched_weight += weight
                matched_count += 1
                all_signals.append(
                    {"label": f"{doc_type}: {label}", "matched": True, "weight": weight}
                )
        scores[doc_type] = _round3(matched_weight / total_weight if total_weight else 0)
        matched_counts[doc_type] = matched_count
    ranked = sorted(
        scores.keys(),
        key=lambda t: (scores[t], matched_counts[t]),
        reverse=True,
    )
    best_type = ranked[0]
    best_score = scores[best_type]
    second_score = scores[ranked[1]] if len(ranked) > 1 else 0
    margin = best_score - second_score
    clear_winner = (
        matched_counts[best_type] >= MIN_SIGNALS
        and best_score >= MIN_SCORE
        and margin >= MIN_MARGIN
    )
    secondary = [
        t for t in ranked[1:] if scores[t] >= MIN_SCORE and matched_counts[t] >= MIN_SIGNALS
    ]
    if clear_winner:
        return {
            "type": best_type,
            "confidence": best_score,
            "signals": all_signals,
            "scores": scores,
            "secondary_types": secondary,
        }
    # No winner: other when it looks like a trucking document, else unknown.
    doc_type = "other" if any(h.search(text) for h in TRUCKING_HINTS) else "unknown"
    return {
        "type": doc_type,
        "confidence": _round3(1 - best_score),
        "signals": all_signals,
        "scores": scores,
        "secondary_types": [],
    }

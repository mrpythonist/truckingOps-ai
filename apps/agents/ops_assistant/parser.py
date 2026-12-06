"""Natural language operations assistant parser (v0.8.3, Agent L).

Pure-function mirror of `apps/api/src/services/assistantService.ts`.
Same normalization, same injection patterns, same intent catalog, same
pattern order — most specific first (load/invoice status with an
identifier), then the general intents.

Deterministic, no model call: a question only selects an intent and,
for load/invoice status, an identifier. Injection-looking input is
refused before any parsing. No raw SQL is ever built from a question
in either implementation.
"""

from __future__ import annotations

import re

INTENTS = (
    "overdue_invoices",
    "outstanding_balance",
    "delayed_loads",
    "missing_pod",
    "load_status",
    "revenue_summary",
    "truck_utilization",
    "driver_documents",
    "exceptions_summary",
    "invoice_status",
)

REQUIRED_PERMISSIONS = {
    "overdue_invoices": "invoices:view",
    "outstanding_balance": "invoices:view",
    "delayed_loads": "loads:view",
    "missing_pod": "loads:view",
    "load_status": "loads:view",
    "revenue_summary": "intelligence:view",
    "truck_utilization": "intelligence:view",
    "driver_documents": "compliance:view",
    "exceptions_summary": "exceptions:view",
    "invoice_status": "invoices:view",
}

INJECTION_PATTERNS = (
    re.compile(r"--"),
    re.compile(r"/\*"),
    re.compile(r"\bunion\s+(all\s+)?select\b"),
    re.compile(r"\bdrop\s+table\b"),
    re.compile(r"\bdelete\s+from\b"),
    re.compile(r"\binsert\s+into\b"),
    re.compile(r"\bor\s+1\s*=\s*1\b"),
    re.compile(r";\s*(drop|delete|update|insert|select)\b"),
)

# (intent, patterns, capture-group index for the identifier or None)
INTENT_PATTERNS: tuple[tuple[str, tuple[re.Pattern, ...], str | None], ...] = (
    (
        "load_status",
        (
            re.compile(r"(?:status of|where is|track)\s+(?:the\s+)?load\s+([a-z0-9][a-z0-9-]*)"),
            re.compile(r"load\s+([a-z0-9][a-z0-9-]*)\s+(?:status|where|location)"),
        ),
        "load_number",
    ),
    (
        "invoice_status",
        (
            re.compile(r"(?:status of|where is)\s+(?:the\s+)?invoice\s+([a-z0-9][a-z0-9-]*)"),
            re.compile(r"invoice\s+([a-z0-9][a-z0-9-]*)\s+status"),
        ),
        "invoice_number",
    ),
    (
        "overdue_invoices",
        (re.compile(r"\boverdue\b.*\binvoices?\b"), re.compile(r"\binvoices?\b.*\boverdue\b")),
        None,
    ),
    (
        "outstanding_balance",
        (
            re.compile(r"\boutstanding\b"),
            re.compile(r"how much .*?\b(owe|owed|due)\b"),
            re.compile(r"\btotal\b.*\b(balance|outstanding)\b"),
            re.compile(r"\bbalance\b.*\b(due|outstanding)\b"),
        ),
        None,
    ),
    (
        "delayed_loads",
        (
            re.compile(r"\b(delayed|late)\b.*\bloads?\b"),
            re.compile(r"\bloads?\b.*\b(delayed|late)\b"),
        ),
        None,
    ),
    (
        "missing_pod",
        (
            re.compile(r"\bmissing\b.*\bpod\b"),
            re.compile(r"\bpod\b.*\bmissing\b"),
            re.compile(r"\bloads?\b.*\bwithout\b.*\bpod\b"),
            re.compile(r"\bno\b.*\bpod\b"),
        ),
        None,
    ),
    (
        "revenue_summary",
        (
            re.compile(r"\brevenue\b"),
            re.compile(r"how much (did we )?(make|earn)"),
            re.compile(r"\bearnings\b"),
        ),
        None,
    ),
    (
        "truck_utilization",
        (
            re.compile(r"\butilization\b"),
            re.compile(r"how busy.*\btrucks?\b"),
            re.compile(r"\btrucks?\b.*\bbusy\b"),
        ),
        None,
    ),
    (
        "driver_documents",
        (
            re.compile(r"\bcdls?\b.*\b(expiring|expired|missing)\b"),
            re.compile(r"\b(expiring|expired)\b.*\bcdls?\b"),
            re.compile(r"\bmedical\b.*\b(expiring|expired|certificate)\b"),
            re.compile(r"\bdriver'?s?\b.*\bdocuments?\b"),
            re.compile(r"\bdocuments?\b.*\b(driver|cdls?|medical)\b"),
        ),
        None,
    ),
    (
        "exceptions_summary",
        (re.compile(r"\bexceptions?\b"), re.compile(r"\bopen\b.*\b(problems|issues)\b")),
        None,
    ),
)


def normalize_question(question: str) -> str:
    """Lowercase, strip trailing punctuation, collapse whitespace."""
    return re.sub(r"\s+", " ", question.lower().strip().rstrip("?!.")).strip()


def looks_like_injection(normalized: str) -> bool:
    return any(pattern.search(normalized) for pattern in INJECTION_PATTERNS)


def parse_question(question: str) -> dict | None:
    """Parse a question to {intent, captures} or None when unsupported."""
    normalized = normalize_question(question)
    if not normalized or looks_like_injection(normalized):
        return None
    for intent, patterns, capture_key in INTENT_PATTERNS:
        for pattern in patterns:
            match = pattern.search(normalized)
            if match:
                captures = {}
                if capture_key:
                    captures[capture_key] = match.group(1)
                return {"intent": intent, "captures": captures}
    return None

"""Payment follow-up aging rules (v0.8.0, Agent I).

Pure-function mirror of `apps/api/src/services/paymentFollowupService.ts`.
Same constants, same rules:

- Balance due = total minus received payments. An invoice with no
  balance due is never overdue.
- Aging buckets (days overdue from the real due date): 0-30, 31-45,
  46-60, and 60+ (more than 60 days overdue). An invoice not yet due is
  `not_due`; an invoice with no due date is `unaged` — never placed in
  an overdue bucket.
- A follow-up draft is built only from invoice facts. No due date, no
  balance due, or no billing email means no draft (the caller gets a
  reason, never invented text).
"""

from __future__ import annotations

from datetime import date

BUCKETS = ("not_due", "0_30", "31_45", "46_60", "61_plus", "unaged")

BUCKET_LABELS = {
    "not_due": "Not yet due",
    "0_30": "0-30 days overdue",
    "31_45": "31-45 days overdue",
    "46_60": "46-60 days overdue",
    "61_plus": "60+ days overdue",
    "unaged": "No due date",
}

KIND_LABELS = {
    "reminder": "Payment reminder",
    "second_notice": "Second payment notice",
    "final_notice": "Final payment notice",
    "dispute_notice": "Payment dispute notice",
}

OVERDUE_BUCKETS = ("0_30", "31_45", "46_60", "61_plus")


def bucketize(days_overdue: int | None) -> str:
    """Aging bucket for a days-overdue count; None means no due date."""
    if days_overdue is None:
        return "unaged"
    if days_overdue < 0:
        return "not_due"
    if days_overdue <= 30:
        return "0_30"
    if days_overdue <= 45:
        return "31_45"
    if days_overdue <= 60:
        return "46_60"
    return "61_plus"


def days_overdue(due_date: str | None, as_of: date | None = None) -> int | None:
    """Whole days from due date to as_of; None when there is no due date."""
    if not due_date:
        return None
    ref = as_of or date.today()
    try:
        due = date.fromisoformat(due_date[:10])
    except ValueError:
        return None
    return (ref - due).days


def balance_due(total_cents: int, paid_cents: int) -> int:
    """Balance due: total minus received payments, never below zero."""
    return max(0, total_cents - paid_cents)


def money(cents: int, currency: str = "USD") -> str:
    return f"{currency} {cents / 100:.2f}"


def build_followup_text(
    kind: str,
    *,
    invoice_number: str,
    load_number: str | None,
    broker_name: str | None,
    customer_name: str | None,
    total_cents: int,
    paid_cents: int,
    due_date: str,
    days: int,
    currency: str = "USD",
) -> dict[str, str]:
    """Draft subject + body from invoice facts. Same wording as the API."""
    label = KIND_LABELS[kind]
    balance = balance_due(total_cents, paid_cents)
    day_word = "day" if days == 1 else "days"
    subject = (
        f"{label}: Invoice {invoice_number} — {money(balance, currency)} "
        f"due ({days} {day_word} overdue)"
    )
    who = broker_name or customer_name or "there"
    load_part = f" for load {load_number}" if load_number else ""
    lines = [
        f"Hello {who},",
        "",
        f"This is a {label.lower()} for invoice {invoice_number}{load_part}.",
        f"Total invoiced: {money(total_cents, currency)}.",
        f"Paid to date: {money(paid_cents, currency)}.",
        f"Balance due: {money(balance, currency)}.",
        f"Due date: {due_date} ({days} {day_word} overdue).",
        "",
        "Please arrange payment or contact us if you believe this invoice is incorrect.",
        "",
        "Thank you,",
    ]
    return {"subject": subject, "body": "\n".join(lines)}

"""Load Intake agent tests (v0.4.1).

The extractor and the graph are tested against the same synthetic
fixtures as the API (tests/fixtures/expected.json). Extraction is
deterministic and rules-based; no LLM call is made anywhere in these
tests.
"""

import json
import os

from fastapi.testclient import TestClient

from load_intake.extractor import extract_rate_confirmation
from load_intake.graph import run_load_intake
from main import app

FIXTURES_DIR = os.path.join(os.path.dirname(__file__), "tests", "fixtures")

client = TestClient(app)


def fixture_text(name: str) -> str:
    with open(os.path.join(FIXTURES_DIR, f"{name}.txt"), encoding="utf-8") as f:
        return f.read()


def expected() -> dict:
    with open(os.path.join(FIXTURES_DIR, "expected.json"), encoding="utf-8") as f:
        return json.load(f)


def test_extractor_matches_expected_fields_for_all_fixtures():
    for name, exp in expected().items():
        result = extract_rate_confirmation(fixture_text(name))
        for key, value in exp.items():
            assert result["fields"][key] == value, f"{name}.{key}"
        assert result["extraction_method"] == "rules"


def test_extractor_flags_injection_fixture():
    result = extract_rate_confirmation(fixture_text("rc-injection"))
    assert result["suspicious_content"] is True
    assert "ignore-previous-instructions" in result["suspicious_matches"]
    assert "approve-this-load" in result["suspicious_matches"]
    # The injection does not change the extracted data.
    assert result["fields"]["load_number"] == "RC-12347"


def test_extractor_missing_fields_have_low_confidence():
    result = extract_rate_confirmation(fixture_text("rc-3-missing-fields"))
    assert result["fields"]["commodity"] is None
    assert result["fields"]["weight_lbs"] is None
    assert result["overall_confidence"] < 0.7


def test_graph_drafts_rc1_and_awaits_approval():
    text = fixture_text("rc-1")
    result = run_load_intake(
        email_subject="Rate Confirmation - Load RC-12345",
        email_body=text,
        attachment_text=text,
        thread_id="test-rc1",
    )
    assert result["classification"] == "rate_confirmation"
    assert result["status"] == "awaiting_approval"
    assert result["validation_issues"] == []
    draft = result["draft"]
    assert draft is not None
    assert draft["load_number"] == "RC-12345"
    assert draft["broker_name"] == "ACME Freight Brokers LLC"
    assert draft["total_rate_cents"] == 260000
    assert draft["pickup"]["city"] == "Dallas"
    assert draft["delivery"]["city"] == "Atlanta"


def test_graph_flags_wrong_dates_as_needs_review():
    text = fixture_text("rc-4-wrong-dates")
    result = run_load_intake(
        email_subject="Rate Confirmation - Load RC-12346",
        email_body=text,
        attachment_text=text,
        thread_id="test-rc4",
    )
    assert result["status"] == "needs_review"
    codes = [issue["code"] for issue in result["validation_issues"]]
    assert "inconsistent_dates" in codes
    # A needs-review draft still exists; a human decides.
    assert result["draft"] is not None


def test_graph_flags_injection_and_never_approves():
    text = fixture_text("rc-injection")
    result = run_load_intake(
        email_subject="Rate Confirmation - Load RC-12347",
        email_body=text,
        attachment_text=text,
        thread_id="test-injection",
    )
    assert result["status"] == "needs_review"
    codes = [issue["code"] for issue in result["validation_issues"]]
    assert "suspicious_content" in codes
    assert result["draft"]["suspicious_content"] is True


def test_graph_skips_non_load_email():
    result = run_load_intake(
        email_subject="Holiday hours",
        email_body="Our office is closed on Monday for the holiday.",
        thread_id="test-skip",
    )
    assert result["classification"] == "other"
    assert result["status"] == "skipped"
    assert result["draft"] is None


def test_graph_fails_honestly_on_empty_text():
    result = run_load_intake(
        email_subject="Rate Confirmation",
        email_body="",
        attachment_text="",
        thread_id="test-empty",
    )
    assert result["status"] == "failed"
    assert result["error"] is not None


def test_run_endpoint_returns_draft():
    text = fixture_text("rc-2")
    response = client.post(
        "/agents/load-intake/run",
        json={
            "email_subject": "Rate Confirmation - Load 77881",
            "email_body": text,
            "attachment_text": text,
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["agent"] == "load_intake"
    assert body["version"] == "0.4.1"
    # rc-2's broker comes from the company-line fallback (confidence 0.7),
    # so the draft needs review — a human confirms the broker name.
    assert body["status"] == "needs_review"
    codes = [issue["code"] for issue in body["validation_issues"]]
    assert "low_confidence" in codes
    assert body["draft"]["load_number"] == "77881"
    assert body["draft"]["total_rate_cents"] == 192000


def test_run_endpoint_validates_input():
    response = client.post("/agents/load-intake/run", json={"email_subject": "", "email_body": ""})
    assert response.status_code == 422

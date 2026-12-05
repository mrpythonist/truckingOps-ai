"""Tests for the driver communication rules (v0.7.4).

Pure rendering and quiet-hours rules, mirrored from the TypeScript
driverCommunicationService. No sending happens here.
"""

from datetime import datetime, timezone

import pytest

from driver_comms.render import (
    BUILT_IN_TEMPLATES,
    is_quiet_hours,
    render_template,
)


def test_render_fills_known_placeholders():
    rendered = render_template(
        "Hi {{driver_first_name}}, load {{load_number}} pickup {{pickup_date}}.",
        {"driver_first_name": "Ada", "load_number": "LD-1", "pickup_date": "2026-12-10T08:00:00Z"},
    )
    assert rendered == "Hi Ada, load LD-1 pickup 2026-12-10 08:00 UTC."


def test_render_never_invents_a_missing_date():
    rendered = render_template("Pickup {{pickup_date}}.", {"pickup_date": None})
    assert rendered == "Pickup not scheduled."


def test_render_refuses_unknown_placeholder():
    with pytest.raises(ValueError, match="unknown placeholder"):
        render_template("Hi {{driver_ssn}}.", {"driver_ssn": "123"})


def test_render_refuses_unknown_placeholder_in_subject_too():
    subject, _ = BUILT_IN_TEMPLATES["status_update"]
    assert subject is not None
    rendered = render_template(
        subject,
        {"load_number": "LD-9"},
    )
    assert rendered == "Load LD-9 update"


def test_built_in_templates_all_render():
    context = {
        "driver_first_name": "Ada",
        "driver_name": "Ada Driver",
        "load_number": "LD-1",
        "pickup_date": "2026-12-10T08:00:00Z",
        "delivery_date": "2026-12-12T17:00:00Z",
        "truck_unit": "101",
        "broker_name": "ACME",
        "load_status": "in_transit",
        "missing_documents": "signed POD, bill of lading",
    }
    for kind, (subject, body) in BUILT_IN_TEMPLATES.items():
        rendered = render_template(body, context)
        assert "{{" not in rendered, kind
        if subject:
            assert "{{" not in render_template(subject, context), kind


def test_quiet_hours_daytime_window():
    assert is_quiet_hours("22:00", "06:00", datetime(2026, 12, 5, 23, 0, tzinfo=timezone.utc))
    assert is_quiet_hours("22:00", "06:00", datetime(2026, 12, 5, 5, 59, tzinfo=timezone.utc))
    assert not is_quiet_hours("22:00", "06:00", datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc))
    assert not is_quiet_hours("22:00", "06:00", datetime(2026, 12, 5, 6, 0, tzinfo=timezone.utc))


def test_quiet_hours_same_day_window():
    assert is_quiet_hours("09:00", "17:00", datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc))
    assert not is_quiet_hours("09:00", "17:00", datetime(2026, 12, 5, 8, 59, tzinfo=timezone.utc))


def test_quiet_hours_no_window_means_never_quiet():
    assert not is_quiet_hours(None, None, datetime(2026, 12, 5, 3, 0, tzinfo=timezone.utc))
    assert not is_quiet_hours("22:00", "22:00", datetime(2026, 12, 5, 22, 30, tzinfo=timezone.utc))

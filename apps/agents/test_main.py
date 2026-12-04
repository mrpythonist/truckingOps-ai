"""Smoke tests for the Phase 1 agent service skeleton.

No agent graph exists yet; these tests assert the service starts, the
health endpoint answers, and the budget guard works.
"""

from fastapi.testclient import TestClient

from main import app
from models import ModelBudgetExceededError, ModelConfig, check_budget

client = TestClient(app)


def test_health_reports_no_agents():
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["agents"] == []


def test_agents_catalog_is_empty():
    response = client.get("/agents")
    assert response.status_code == 200
    assert response.json() == {"data": []}


def test_budget_guard_stops_overspend():
    config = ModelConfig(provider="test", model="test-model", max_cost_cents_per_run=100)
    check_budget(config, 100)  # At the budget: allowed.
    try:
        check_budget(config, 101)
    except ModelBudgetExceededError:
        return
    raise AssertionError("expected ModelBudgetExceededError above the budget")

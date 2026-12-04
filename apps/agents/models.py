"""Model abstraction layer.

Agents call LLMs through this interface only, so the provider and model
can change per tenant, per agent, or per cost budget without rewriting
agents. No agent hardcodes a provider. No model call is made in Phase 1:
this module defines the interface and the budget guard, and the first
implementation ships with the first agent in Phase 2.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class ModelCall:
    """One LLM call, recorded for cost tracking (see PROJECT_ARCHITECTURE.md §7)."""

    model: str
    tokens_in: int
    tokens_out: int
    estimated_cost_cents: int


class ModelBudgetExceededError(Exception):
    """Raised when a run exceeds its configured token or cost budget."""


@dataclass
class ModelConfig:
    """Per-agent model selection. Cheap models for classification, stronger
    models only where measured accuracy requires it."""

    provider: str
    model: str
    max_tokens: int = 4096
    max_cost_cents_per_run: int = 500


def check_budget(config: ModelConfig, spent_cents: int) -> None:
    """Stop a run before it spends more than its budget."""
    if spent_cents > config.max_cost_cents_per_run:
        raise ModelBudgetExceededError(
            f"Run cost {spent_cents}c exceeds budget {config.max_cost_cents_per_run}c "
            f"for model {config.model}"
        )

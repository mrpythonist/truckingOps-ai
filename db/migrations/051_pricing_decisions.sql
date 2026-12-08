-- v1.0.3 Revenue Validation (Phase 10).
--
-- Pricing decisions: the record of a pricing change and its
-- evidence. A decision here does NOT itself change a plan price —
-- the price changes only through the existing
-- PATCH /v1/admin/pricing-plans/:key endpoint — so the decision
-- record and the price change are two separate audited steps. A
-- decision with no evidence is rejected by the API. No decisions
-- are seeded: a decision exists only because a Platform Admin
-- recorded one from pilot evidence.

CREATE TABLE pricing_decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_key TEXT NOT NULL,
  old_monthly_price_cents INTEGER,
  new_monthly_price_cents INTEGER,
  evidence TEXT NOT NULL,
  decided_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX pricing_decisions_plan_key_idx ON pricing_decisions (plan_key);

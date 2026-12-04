-- 009_billing_and_usage.sql
-- Subscriptions and usage records (metering for GaaS billing).

CREATE TABLE subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  plan TEXT NOT NULL CHECK (plan IN ('starter', 'growth', 'professional', 'enterprise')),
  status TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial', 'active', 'past_due', 'cancelled')),
  monthly_price_cents INT,
  onboarding_fee_cents INT,
  current_period_start DATE,
  current_period_end DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX subscriptions_organization_id_idx ON subscriptions (organization_id);
CREATE INDEX subscriptions_status_idx ON subscriptions (status);

CREATE TABLE usage_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  metric TEXT NOT NULL CHECK (metric IN ('agent_execution', 'document_processed', 'llm_tokens', 'api_request', 'storage_gb', 'human_review_minutes')),
  quantity NUMERIC NOT NULL,
  unit_cost_cents INT,
  agent_execution_id UUID REFERENCES agent_executions (id) ON DELETE SET NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX usage_records_organization_id_idx ON usage_records (organization_id);
CREATE INDEX usage_records_metric_idx ON usage_records (metric);
CREATE INDEX usage_records_recorded_at_idx ON usage_records (recorded_at);

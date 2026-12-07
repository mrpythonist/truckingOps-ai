-- Migration 044: Usage and Cost Management (v0.9.3).
--
-- cost_rates: the platform's unit cost per metered metric, in cents.
-- A NULL unit_cost_cents means "not yet measured": the pilot has not
-- produced a real cost for that metric, so no cost or margin is ever
-- computed from an invented number — summaries and margins report
-- cost_known=false and name the unpriced metrics instead. Rates are
-- set by a Platform Admin when measured costs exist.
--
-- usage_limits: one quantity cap per organisation + metric + period
-- ('month'). When month-to-date usage reaches the limit, the summary
-- reports limit_exceeded; the limit is a reporting threshold, not a
-- hard block — agents are never stopped mid-flight by a limit row.
--
-- cost_alerts: alert rules with state. 'active' = armed, not yet
-- fired; 'triggered' = month-to-date cost reached the threshold;
-- 'acknowledged' = an operator saw it. When the cost falls back
-- below the threshold, a triggered alert re-arms to 'active'.
--
-- usage_records (migration 009) is the meter: recordUsage inserts
-- rows there, and the load-intake pipeline records one
-- agent_execution row per agent execution (see
-- services/loadIntakePipeline.ts).
--
-- Permissions added here:
--   usage:view   — Owner, Office/AR Clerk
--   usage:manage — Owner, Platform Admin
--
-- NOTE: keep the permissions list in sync with tests/migrations.test.ts
-- (64 permissions after this migration: 62 + usage:view + usage:manage).

INSERT INTO permissions (key, description) VALUES
  ('usage:view', 'View usage, costs, limits, and alerts'),
  ('usage:manage', 'Record usage and manage cost alerts')
ON CONFLICT (key) DO NOTHING;

-- Owner: both keys. Office/AR Clerk: view. Platform Admin: manage.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('usage:view', 'usage:manage')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key = 'usage:view'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000005', id FROM permissions
WHERE key = 'usage:manage'
ON CONFLICT DO NOTHING;

CREATE TABLE cost_rates (
  metric TEXT PRIMARY KEY CHECK (metric IN (
    'agent_execution', 'document_processed', 'llm_tokens',
    'api_request', 'storage_gb', 'human_review_minutes'
  )),
  unit_cost_cents INT CHECK (unit_cost_cents IS NULL OR unit_cost_cents >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  set_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- No measured costs exist yet: every rate starts NULL (unpriced).
-- Set them only from measured pilot costs, never from a guess.
INSERT INTO cost_rates (metric, unit_cost_cents) VALUES
  ('agent_execution', NULL),
  ('document_processed', NULL),
  ('llm_tokens', NULL),
  ('api_request', NULL),
  ('storage_gb', NULL),
  ('human_review_minutes', NULL);

CREATE TABLE usage_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  metric TEXT NOT NULL CHECK (metric IN (
    'agent_execution', 'document_processed', 'llm_tokens',
    'api_request', 'storage_gb', 'human_review_minutes'
  )),
  limit_quantity NUMERIC NOT NULL CHECK (limit_quantity > 0),
  period TEXT NOT NULL DEFAULT 'month' CHECK (period = 'month'),
  alert_at_percent INT NOT NULL DEFAULT 80 CHECK (alert_at_percent > 0 AND alert_at_percent <= 100),
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX usage_limits_org_metric_period_unique
  ON usage_limits (organization_id, metric, period);

CREATE TABLE cost_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  metric TEXT NOT NULL CHECK (metric IN (
    'agent_execution', 'document_processed', 'llm_tokens',
    'api_request', 'storage_gb', 'human_review_minutes'
  )),
  threshold_cents INT NOT NULL CHECK (threshold_cents > 0),
  usage_cents INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'triggered', 'acknowledged')),
  triggered_at TIMESTAMPTZ,
  acknowledged_by UUID REFERENCES users (id) ON DELETE SET NULL,
  acknowledged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX cost_alerts_org_idx ON cost_alerts (organization_id);
CREATE INDEX cost_alerts_status_idx ON cost_alerts (status);

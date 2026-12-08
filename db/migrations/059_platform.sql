-- v2.0.0 Multi-Product Agentic Operations Platform (Phase 11).
--
-- The capstone version ties the platform together: a product catalog
-- (products, seeded from the modules the platform actually has),
-- per-tenant product enablement and configuration
-- (organization_products), per-tenant resource quotas
-- (tenant_quotas, enforced as a report, not as a hidden cap —
-- nothing here blocks a tenant silently), cross-product
-- orchestrations (orchestrations + orchestration_runs: ordered
-- steps that run real read-only computations from the enabled
-- products), and tiered usage pricing (usage_price_tiers, a preview
-- of what the current month would cost under tiered pricing versus
-- the flat cost rates).
--
-- Nothing here is a claim about the business: products are modules,
-- quotas are limits a human sets, orchestrations run computations
-- that already exist, and the price preview is a preview.

CREATE TABLE products (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  requires_permission TEXT NOT NULL,
  enabled_by_default BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO products (key, name, description, requires_permission, enabled_by_default) VALUES
  ('load_to_invoice', 'Load-to-Invoice Automation', 'Load intake, document matching, invoice generation and approval, billing.', 'loads:view', TRUE),
  ('dispatch_operations', 'Dispatch Operations', 'Profile-aware dispatch recommendations, assignment checks, and conflict detection.', 'dispatch:view', TRUE),
  ('voice_operations', 'Voice and Communication Operations', 'Voice workflow guardrails and call records. Record-keeping, not telephony.', 'communications:view', TRUE),
  ('tms_ecosystem', 'TMS Ecosystem', 'Integration adapter registry, sync runs, health, and onboarding steps.', 'integrations:view', TRUE),
  ('business_intelligence', 'Advanced Business Intelligence', 'Customer KPIs, trends, revenue forecasts, cost analysis, and recommendations.', 'intelligence:view', TRUE),
  ('managed_operations', 'Scalable Managed Operations', 'Supervision queues, workload routing, health monitoring, cost budgets, onboarding targets.', 'service:view', TRUE),
  ('enterprise', 'Enterprise Readiness', 'Enterprise settings, audit query, security posture, custom integrations, onboarding plans, compliance readiness.', 'enterprise:view', FALSE)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE organization_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  product_key TEXT NOT NULL REFERENCES products (key) ON DELETE RESTRICT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  config JSONB NOT NULL DEFAULT '{}',
  enabled_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX organization_products_org_product_unique
  ON organization_products (organization_id, product_key);
CREATE INDEX organization_products_organization_id_idx
  ON organization_products (organization_id);

CREATE TABLE tenant_quotas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  resource TEXT NOT NULL CHECK (resource IN ('agents', 'users', 'integrations', 'workflows_monthly', 'storage_gb')),
  limit_value NUMERIC NOT NULL CHECK (limit_value >= 0),
  updated_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tenant_quotas_org_resource_unique
  ON tenant_quotas (organization_id, resource);

CREATE TABLE orchestrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  steps JSONB NOT NULL DEFAULT '[]',
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX orchestrations_organization_id_idx ON orchestrations (organization_id);

CREATE TABLE orchestration_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  orchestration_id UUID NOT NULL REFERENCES orchestrations (id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  results JSONB NOT NULL DEFAULT '[]',
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX orchestration_runs_orchestration_id_idx ON orchestration_runs (orchestration_id);

CREATE TABLE usage_price_tiers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  metric TEXT NOT NULL CHECK (metric IN ('agent_execution', 'document_processed', 'llm_tokens', 'api_request', 'storage_gb', 'human_review_minutes')),
  min_quantity NUMERIC NOT NULL CHECK (min_quantity >= 0),
  max_quantity NUMERIC CHECK (max_quantity IS NULL OR max_quantity > min_quantity),
  unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX usage_price_tiers_metric_idx ON usage_price_tiers (metric);

-- Default tiered pricing: volume discounts on the metered metrics.
-- These are platform defaults; they are not a price list promise to
-- any customer (billing terms are contractual, not in this table).
INSERT INTO usage_price_tiers (metric, min_quantity, max_quantity, unit_cost_cents) VALUES
  ('agent_execution', 0, 1000, 50),
  ('agent_execution', 1001, 10000, 40),
  ('agent_execution', 10001, NULL, 30),
  ('document_processed', 0, 500, 25),
  ('document_processed', 501, 5000, 20),
  ('document_processed', 5001, NULL, 15),
  ('llm_tokens', 0, 100000, 1),
  ('llm_tokens', 100001, NULL, 1),
  ('api_request', 0, 10000, 1),
  ('api_request', 10001, NULL, 1)
ON CONFLICT DO NOTHING;

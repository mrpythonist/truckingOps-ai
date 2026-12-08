-- v1.6.0 Scalable Managed Operations (Phase 11).
--
-- Supervision queues and workload routing, automated customer-health
-- monitoring, AI cost budgets, standardized onboarding targets, and
-- the service-delivery margin view. A queue is where one kind of
-- operational work goes; a route sends one exception type to one
-- queue. Health monitors run checks against the real tables
-- (pending approvals, dead-letter jobs, unmeasured costs, open
-- exceptions, stale loads) and record pass/warn/fail with the
-- measured value — never an asserted healthy. A cost budget caps
-- one usage scope per month; the status is computed from real usage
-- and measured rates. An onboarding target is the standard number of
-- days a customer onboarding should take; the report compares the
-- real checklist against it.

CREATE TABLE supervision_queues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT,
  exception_types JSONB NOT NULL DEFAULT '[]',
  assigned_to UUID REFERENCES users (id) ON DELETE SET NULL,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX supervision_queues_org_name_unique
  ON supervision_queues (organization_id, name);
CREATE INDEX supervision_queues_organization_id_idx
  ON supervision_queues (organization_id);

CREATE TABLE workload_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  exception_type TEXT NOT NULL,
  queue_id UUID NOT NULL REFERENCES supervision_queues (id) ON DELETE CASCADE,
  priority INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX workload_routes_org_type_unique
  ON workload_routes (organization_id, exception_type);
CREATE INDEX workload_routes_queue_id_idx ON workload_routes (queue_id);

CREATE TABLE health_monitors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  check_key TEXT NOT NULL CHECK (check_key IN ('pending_approvals_age', 'failed_jobs', 'unmeasured_costs', 'open_exceptions', 'stale_loads')),
  thresholds JSONB NOT NULL DEFAULT '{}',
  last_run_at TIMESTAMPTZ,
  last_status TEXT CHECK (last_status IS NULL OR last_status IN ('pass', 'warn', 'fail')),
  last_value JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX health_monitors_org_check_unique
  ON health_monitors (organization_id, check_key);

CREATE TABLE cost_budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  scope TEXT NOT NULL CHECK (scope IN ('all', 'agent_execution', 'document_processed', 'llm_tokens', 'api_request', 'storage_gb', 'human_review_minutes')),
  monthly_budget_cents INTEGER NOT NULL CHECK (monthly_budget_cents > 0),
  alert_at_percent INTEGER NOT NULL DEFAULT 80 CHECK (alert_at_percent BETWEEN 1 AND 100),
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX cost_budgets_org_scope_unique
  ON cost_budgets (organization_id, scope);

CREATE TABLE onboarding_targets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL UNIQUE REFERENCES organizations (id) ON DELETE RESTRICT,
  sla_days INTEGER NOT NULL DEFAULT 14 CHECK (sla_days BETWEEN 1 AND 90),
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

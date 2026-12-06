-- Migration 038: Operations Intelligence (v0.8.2).
--
-- operations_reports stores generated report snapshots: one row per
-- organisation, kind, and period. A report is always computed from the
-- database at generation time — never model-generated — and the payload
-- is the frozen computation for that period.
--
-- Permissions added here:
--   intelligence:view     — Owner, Dispatcher, Office/AR Clerk, Safety
--   intelligence:generate — Owner, Office/AR Clerk
--
-- NOTE: keep the permissions list in sync with tests/migrations.test.ts
-- (53 permissions after this migration: 51 + intelligence:view +
-- intelligence:generate).

CREATE TABLE operations_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN (
    'daily_summary', 'revenue', 'utilization', 'delayed_loads',
    'missing_pod', 'outstanding_invoices', 'exceptions_summary'
  )),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  payload JSONB NOT NULL,
  generated_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT operations_reports_period_order CHECK (period_end >= period_start),
  CONSTRAINT operations_reports_one_per_period UNIQUE (organization_id, kind, period_start, period_end)
);
CREATE INDEX operations_reports_organization_id_idx ON operations_reports (organization_id);
CREATE INDEX operations_reports_kind_period_idx ON operations_reports (organization_id, kind, period_start);

INSERT INTO permissions (key, description)
VALUES
  ('intelligence:view', 'View operations intelligence reports'),
  ('intelligence:generate', 'Generate and store operations intelligence reports')
ON CONFLICT (key) DO NOTHING;

-- Grants: view to every operational role; generate to Owner + Office/AR Clerk.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions WHERE key = 'intelligence:view'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions WHERE key = 'intelligence:view'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions WHERE key = 'intelligence:view'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000004', id FROM permissions WHERE key = 'intelligence:view'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions WHERE key = 'intelligence:generate'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions WHERE key = 'intelligence:generate'
ON CONFLICT DO NOTHING;

-- 014_workflow_schedules.sql
-- Workflow schedules (v0.3.3) and exception permissions.
-- Schedules are stored and validated here; timed execution is deferred
-- to the Phase 3 agent runtime, so next_run_at stays NULL until the
-- scheduler runs. Nothing here claims a schedule has run.
-- Also adds workflow_executions.error: the worker records why a run
-- failed (in Phase 2: no agent runtime registered).

ALTER TABLE workflow_executions ADD COLUMN IF NOT EXISTS error TEXT;

CREATE TABLE workflow_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  workflow_id UUID NOT NULL REFERENCES workflows (id) ON DELETE RESTRICT,
  cron TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  next_run_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX workflow_schedules_org_workflow_cron_unique
  ON workflow_schedules (organization_id, workflow_id, cron);
CREATE INDEX workflow_schedules_organization_id_idx
  ON workflow_schedules (organization_id);

-- Exception permissions (no exceptions:* keys existed before).
INSERT INTO permissions (key, description) VALUES
  ('exceptions:view', 'View exceptions'),
  ('exceptions:manage', 'Assign and resolve exceptions')
ON CONFLICT (key) DO NOTHING;

-- Owner: both. Dispatcher and Office/AR Clerk: view + manage (triage).
-- Safety: view only. Dismiss stays Owner-only via organization:manage.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('exceptions:view', 'exceptions:manage')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions
WHERE key IN ('exceptions:view', 'exceptions:manage')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key IN ('exceptions:view', 'exceptions:manage')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000004', id FROM permissions
WHERE key IN ('exceptions:view')
ON CONFLICT DO NOTHING;

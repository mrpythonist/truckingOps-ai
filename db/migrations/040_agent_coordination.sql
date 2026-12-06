-- Migration 040: Agent Coordination (v0.8.4).
--
-- shared_workflow_state: one versioned value per organisation, subject,
-- and key. Optimistic concurrency: a writer passes the version it
-- read; a stale version is refused (409) and nothing is overwritten.
--
-- agent_handoffs: work passed from one agent to another for one
-- subject. Statuses: pending -> accepted -> completed, or failed at
-- any point before completion. Completed/failed are terminal.
--
-- agent_tasks: work claimed by agents with duplicate prevention. The
-- dedupe key is unique per organisation: creating a task with a key
-- that already exists returns the existing task instead of a second
-- row. Claiming is atomic (UPDATE ... WHERE status = 'pending').
--
-- exception_routes: where an exception of a given type goes — a role
-- or a named user. One row per organisation + type; at most one
-- default route per organisation (partial unique index).
--
-- workflow_executions.recovered_from_id: recovery creates a NEW
-- execution row linked to the failed one; the original stays failed
-- (its history is never rewritten).
--
-- Permissions added here:
--   coordination:view   — Owner, Dispatcher, Office/AR Clerk, Safety
--   coordination:manage — Owner, Dispatcher
--
-- NOTE: keep the permissions list in sync with tests/migrations.test.ts
-- (56 permissions after this migration: 54 + coordination:view +
-- coordination:manage).

CREATE TABLE shared_workflow_state (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('load', 'invoice', 'driver', 'truck', 'trailer', 'broker')),
  subject_id UUID NOT NULL,
  state_key TEXT NOT NULL,
  state_value JSONB NOT NULL,
  version INT NOT NULL DEFAULT 1,
  updated_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT shared_workflow_state_one_per_key UNIQUE (organization_id, subject_type, subject_id, state_key)
);
CREATE INDEX shared_workflow_state_subject_idx ON shared_workflow_state (organization_id, subject_type, subject_id);

CREATE TABLE agent_handoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  from_agent TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('load', 'invoice', 'driver', 'truck', 'trailer', 'broker')),
  subject_id UUID NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'completed', 'failed')),
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agent_handoffs_different_agents CHECK (from_agent <> to_agent)
);
CREATE INDEX agent_handoffs_organization_id_idx ON agent_handoffs (organization_id);
CREATE INDEX agent_handoffs_to_agent_idx ON agent_handoffs (organization_id, to_agent, status);

CREATE TABLE agent_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  agent TEXT NOT NULL,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('load', 'invoice', 'driver', 'truck', 'trailer', 'broker')),
  subject_id UUID NOT NULL,
  dedupe_key TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'completed', 'failed')),
  claimed_by UUID REFERENCES users (id) ON DELETE SET NULL,
  claimed_at TIMESTAMPTZ,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agent_tasks_one_per_dedupe_key UNIQUE (organization_id, dedupe_key)
);
CREATE INDEX agent_tasks_organization_id_idx ON agent_tasks (organization_id);
CREATE INDEX agent_tasks_agent_status_idx ON agent_tasks (organization_id, agent, status);

CREATE TABLE exception_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  exception_type TEXT NOT NULL,
  role_id UUID REFERENCES roles (id) ON DELETE SET NULL,
  user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT exception_routes_one_per_type UNIQUE (organization_id, exception_type),
  CONSTRAINT exception_routes_target CHECK (role_id IS NOT NULL OR user_id IS NOT NULL)
);
CREATE UNIQUE INDEX exception_routes_one_default_idx
  ON exception_routes (organization_id) WHERE is_default;

ALTER TABLE workflow_executions
  ADD COLUMN recovered_from_id UUID REFERENCES workflow_executions (id) ON DELETE SET NULL;

INSERT INTO permissions (key, description)
VALUES
  ('coordination:view', 'View agent coordination state, handoffs, tasks, and routes'),
  ('coordination:manage', 'Manage agent coordination: state, handoffs, tasks, routes, recovery')
ON CONFLICT (key) DO NOTHING;

-- Grants: view to every operational role; manage to Owner + Dispatcher.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions WHERE key = 'coordination:view'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions WHERE key = 'coordination:view'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions WHERE key = 'coordination:view'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000004', id FROM permissions WHERE key = 'coordination:view'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions WHERE key = 'coordination:manage'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions WHERE key = 'coordination:manage'
ON CONFLICT DO NOTHING;

-- 012_phase2_permissions.sql
-- New permission keys for Phase 2 (v0.3.1 portal, v0.3.3 workflows,
-- v0.3.4 approval policies) and their role assignments.
-- Trailers stay under trucks:view / trucks:manage and customers under
-- brokers:view / brokers:manage, as seeded in migration 001.
-- The Owner grant in 001 ran once, so new keys are granted to Owner
-- explicitly here (they are not picked up automatically).

INSERT INTO permissions (key, description) VALUES
  ('fleets:view', 'View fleets'),
  ('fleets:manage', 'Manage fleets'),
  ('workflows:view', 'View workflows and their executions'),
  ('workflows:manage', 'Manage workflows, schedules and retries'),
  ('approvals:configure', 'Configure approval policies')
ON CONFLICT (key) DO NOTHING;

-- Owner: all new tenant permissions.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('fleets:view', 'fleets:manage', 'workflows:view', 'workflows:manage', 'approvals:configure')
ON CONFLICT DO NOTHING;

-- Dispatcher: view fleets and workflows; no management, no policy config.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions
WHERE key IN ('fleets:view', 'workflows:view')
ON CONFLICT DO NOTHING;

-- Office/AR Clerk: view workflows.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key IN ('workflows:view')
ON CONFLICT DO NOTHING;

-- Safety: view fleets and workflows.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000004', id FROM permissions
WHERE key IN ('fleets:view', 'workflows:view')
ON CONFLICT DO NOTHING;

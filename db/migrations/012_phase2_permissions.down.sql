-- 012_phase2_permissions.down.sql
-- Remove the Phase 2 permission keys and their role grants.
DELETE FROM role_permissions WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN (
    'fleets:view', 'fleets:manage', 'workflows:view', 'workflows:manage', 'approvals:configure'));
DELETE FROM permissions WHERE key IN (
  'fleets:view', 'fleets:manage', 'workflows:view', 'workflows:manage', 'approvals:configure');

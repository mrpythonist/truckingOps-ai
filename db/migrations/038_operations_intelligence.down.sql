-- Migration 038 down: drop operations_reports and the two intelligence
-- permissions. The permissions have no dependents outside this migration
-- (no other table references them), so the delete is safe.

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('intelligence:view', 'intelligence:generate')
);
DELETE FROM permissions WHERE key IN ('intelligence:view', 'intelligence:generate');
DROP TABLE IF EXISTS operations_reports;

-- 014_workflow_schedules.down.sql
ALTER TABLE workflow_executions DROP COLUMN IF EXISTS error;
DROP TABLE workflow_schedules;
DELETE FROM role_permissions WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('exceptions:view', 'exceptions:manage'));
DELETE FROM permissions WHERE key IN ('exceptions:view', 'exceptions:manage');

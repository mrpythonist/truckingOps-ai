-- Migration 040 down: drop the coordination tables and the two
-- coordination permissions, and remove the recovery link column.
-- The permissions have no dependents outside this migration.

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('coordination:view', 'coordination:manage')
);
DELETE FROM permissions WHERE key IN ('coordination:view', 'coordination:manage');
ALTER TABLE workflow_executions DROP COLUMN IF EXISTS recovered_from_id;
DROP TABLE IF EXISTS exception_routes;
DROP TABLE IF EXISTS agent_tasks;
DROP TABLE IF EXISTS agent_handoffs;
DROP TABLE IF EXISTS shared_workflow_state;

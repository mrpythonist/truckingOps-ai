-- Migration 039 down: drop assistant_queries and the assistant:ask
-- permission. The permission has no dependents outside this migration.

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE key = 'assistant:ask'
);
DELETE FROM permissions WHERE key = 'assistant:ask';
DROP TABLE IF EXISTS assistant_queries;

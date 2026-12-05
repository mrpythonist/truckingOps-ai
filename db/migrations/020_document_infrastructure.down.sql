-- 020_document_infrastructure.down.sql
-- Reverses 020_document_infrastructure.sql. Version rows are deleted
-- with their document (CASCADE); the stored files themselves are NOT
-- removed by a migration rollback — purge them through the API if the
-- rollback is permanent.

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('documents:process', 'documents:delete')
);
DELETE FROM permissions WHERE key IN ('documents:process', 'documents:delete');

ALTER TABLE documents
  DROP COLUMN IF EXISTS retain_until,
  DROP COLUMN IF EXISTS current_version;

DROP TABLE IF EXISTS document_retention_policies;
DROP TABLE IF EXISTS document_versions;

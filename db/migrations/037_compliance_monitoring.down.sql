-- 037_compliance_monitoring.down.sql
-- Down migration note: the evaluations table is append-only history in
-- practice; the drop below removes it along with the documents and
-- tasks. Only compliance:manage was added by this version
-- (compliance:view predates it, seeded by migration 001); remove just
-- that key and its grants, and leave compliance:view in place.

DROP TABLE IF EXISTS compliance_evaluations;
DROP TABLE IF EXISTS compliance_tasks;
DROP TABLE IF EXISTS compliance_documents;

DELETE FROM role_permissions WHERE permission_id IN (
  SELECT id FROM permissions WHERE key = 'compliance:manage'
);
DELETE FROM permissions WHERE key = 'compliance:manage';

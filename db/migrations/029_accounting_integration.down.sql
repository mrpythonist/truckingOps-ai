-- 029_accounting_integration.down.sql
DROP TABLE IF EXISTS accounting_invoice_syncs;
DROP TABLE IF EXISTS accounting_sync_runs;
DROP TABLE IF EXISTS accounting_customer_mappings;
DROP TABLE IF EXISTS accounting_connections;
DELETE FROM role_permissions WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('accounting:view', 'accounting:manage')
);
DELETE FROM permissions WHERE key IN ('accounting:view', 'accounting:manage');

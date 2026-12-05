-- 025_invoice_management.down.sql
DROP TRIGGER IF EXISTS invoice_history_no_update ON invoice_history;
DROP FUNCTION IF EXISTS prevent_invoice_history_mutation();
DROP TABLE IF EXISTS invoice_history;
DROP TABLE IF EXISTS invoice_number_sequences;
ALTER TABLE invoice_line_items DROP COLUMN IF EXISTS sequence;
DROP INDEX IF EXISTS invoices_one_active_per_load_unique;
DELETE FROM role_permissions WHERE permission_id IN
  (SELECT id FROM permissions WHERE key LIKE 'invoices:%');
DELETE FROM permissions WHERE key LIKE 'invoices:%';

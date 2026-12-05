-- 034_broker_communication.down.sql

ALTER TABLE exceptions DROP CONSTRAINT IF EXISTS exceptions_type_check;
ALTER TABLE exceptions ADD CONSTRAINT exceptions_type_check
  CHECK (type IN ('missing_field', 'duplicate_candidate', 'rate_mismatch',
    'missing_document', 'document_mismatch', 'overdue_invoice',
    'compliance_flag', 'integration_error', 'agent_error',
    'approval_rejected'));

DROP TABLE IF EXISTS broker_communications;

DELETE FROM role_permissions WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('communications:view', 'communications:manage')
);
DELETE FROM permissions WHERE key IN ('communications:view', 'communications:manage');

-- 036_payment_followup.down.sql
-- Down migration note: the exceptions CHECK cannot be restored while
-- rows of type 'payment_dispute' exist, and payment_followups rows
-- referenced by approvals block the drop. Delete those rows first
-- (same data-dependency as migrations 034/035).

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_subject_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_subject_type_check
  CHECK (subject_type IN ('load_draft', 'invoice_draft', 'outbound_email',
    'broker_communication', 'invoice_submission', 'load_change',
    'dispatch_assignment', 'driver_message'));

ALTER TABLE exceptions DROP CONSTRAINT IF EXISTS exceptions_type_check;
ALTER TABLE exceptions ADD CONSTRAINT exceptions_type_check
  CHECK (type IN ('missing_field', 'duplicate_candidate', 'rate_mismatch',
    'missing_document', 'document_mismatch', 'overdue_invoice',
    'compliance_flag', 'integration_error', 'agent_error',
    'approval_rejected', 'unusual_broker_request', 'communication_failed'));

DROP TABLE IF EXISTS payment_followups;

-- Only payments:manage was added by this version (payments:view
-- predates it, seeded by migration 001); remove just that key and its
-- grants, and leave payments:view in place.
DELETE FROM role_permissions WHERE permission_id IN (
  SELECT id FROM permissions WHERE key = 'payments:manage'
);
DELETE FROM permissions WHERE key = 'payments:manage';

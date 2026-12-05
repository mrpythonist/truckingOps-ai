-- 035_driver_communication.down.sql

ALTER TABLE exceptions DROP CONSTRAINT IF EXISTS exceptions_type_check;
ALTER TABLE exceptions ADD CONSTRAINT exceptions_type_check
  CHECK (type IN ('missing_field', 'duplicate_candidate', 'rate_mismatch',
    'missing_document', 'document_mismatch', 'overdue_invoice',
    'compliance_flag', 'integration_error', 'agent_error',
    'approval_rejected', 'unusual_broker_request'));

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_subject_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_subject_type_check
  CHECK (subject_type IN ('load_draft', 'invoice_draft', 'outbound_email',
    'broker_communication', 'invoice_submission', 'load_change',
    'dispatch_assignment'));

DROP TABLE IF EXISTS driver_messages;
DROP TABLE IF EXISTS message_templates;
DROP TABLE IF EXISTS driver_communication_preferences;

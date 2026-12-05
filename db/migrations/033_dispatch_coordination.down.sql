-- 033_dispatch_coordination.down.sql

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_subject_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_subject_type_check
  CHECK (subject_type IN ('load_draft', 'invoice_draft', 'outbound_email',
    'broker_communication', 'invoice_submission', 'load_change'));

DROP TABLE IF EXISTS dispatch_assignment_events;
DROP TABLE IF EXISTS dispatch_assignments;

DELETE FROM role_permissions WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('dispatch:view', 'dispatch:manage')
);
DELETE FROM permissions WHERE key IN ('dispatch:view', 'dispatch:manage');

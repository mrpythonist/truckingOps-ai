-- 035_driver_communication.sql
-- Driver Communication Workflows (v0.7.4): driver communication
-- preferences, approved message templates, pickup/delivery/document
-- reminders, escalation handling, communication history.
--
-- A driver message is a DRAFT until a human approves it in the
-- Approval Center (subject_type 'driver_message'): approval executes
-- the send through the log-mode path (email via the log-mode mailer;
-- SMS/app have no provider wired, so they are recorded as logged with
-- transport 'log', never actually delivered). Templates must be
-- approved before they can be used. Messages are never created during
-- a driver's quiet hours unless explicitly scheduled outside them,
-- and a driver who opted out or has no contact for the channel cannot
-- be messaged (a clear 409 + a 'communication_failed' exception, not
-- a silent skip).

CREATE TABLE driver_communication_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  driver_id UUID NOT NULL REFERENCES drivers (id) ON DELETE CASCADE,
  channel TEXT NOT NULL DEFAULT 'sms' CHECK (channel IN ('sms', 'email', 'app')),
  quiet_hours_start TIME,
  quiet_hours_end TIME,
  language TEXT NOT NULL DEFAULT 'en',
  opted_out BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX driver_communication_preferences_org_driver_unique
  ON driver_communication_preferences (organization_id, driver_id);

CREATE TABLE message_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('pickup_reminder', 'delivery_reminder',
    'document_reminder', 'status_update', 'custom')),
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'email', 'app')),
  subject TEXT,
  body TEXT NOT NULL,
  approved BOOLEAN NOT NULL DEFAULT FALSE,
  approved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX message_templates_org_kind_idx ON message_templates (organization_id, kind);

CREATE TABLE driver_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  driver_id UUID NOT NULL REFERENCES drivers (id) ON DELETE CASCADE,
  load_id UUID REFERENCES loads (id) ON DELETE SET NULL,
  template_id UUID REFERENCES message_templates (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pickup_reminder', 'delivery_reminder',
    'document_reminder', 'status_update', 'custom')),
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'email', 'app')),
  recipient TEXT NOT NULL,
  subject TEXT,
  body_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'logged',
                      'failed', 'rejected', 'cancelled')),
  approval_id UUID REFERENCES approvals (id) ON DELETE SET NULL,
  scheduled_for TIMESTAMPTZ,
  logged_at TIMESTAMPTZ,
  failure_reason TEXT,
  requested_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decided_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX driver_messages_org_driver_idx ON driver_messages (organization_id, driver_id);
CREATE INDEX driver_messages_org_load_idx ON driver_messages (organization_id, load_id);
CREATE INDEX driver_messages_org_status_idx ON driver_messages (organization_id, status);

-- Approval subject for driver messages + exception type for failed
-- driver communication (same constraint-extension pattern as 033/034).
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

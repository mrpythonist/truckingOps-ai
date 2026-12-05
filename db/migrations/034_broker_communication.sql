-- 034_broker_communication.sql
-- Broker Communication Agent (v0.7.3): incoming email classification,
-- load context retrieval, status/pickup/delivery confirmation drafts,
-- missing-information requests, communication approval, history.
--
-- A broker_communications row is either inbound (a synced email, read
-- and classified) or outbound (a draft prepared from real load data).
-- Outbound rows are DRAFTS ONLY until a human approves them in the
-- Approval Center (subject_type 'broker_communication'): approval
-- executes the send, and the send is the log-mode mailer (EMAIL_MODE
-- 'log' records the message, never sends it). Unusual broker requests
-- (rate changes, cancellations, detention claims, chargebacks) are
-- escalated as exceptions and never answered with a commitment.

CREATE TABLE broker_communications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID REFERENCES loads (id) ON DELETE SET NULL,
  email_message_id UUID REFERENCES email_messages (id) ON DELETE SET NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  kind TEXT NOT NULL CHECK (kind IN ('status_update', 'pickup_confirmation',
    'delivery_confirmation', 'missing_information', 'inbound_email', 'escalation')),
  classification TEXT,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  recipient TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'logged',
                      'rejected', 'cancelled', 'escalated')),
  approval_id UUID REFERENCES approvals (id) ON DELETE SET NULL,
  requested_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decided_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  logged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX broker_communications_org_load_idx ON broker_communications (organization_id, load_id);
CREATE INDEX broker_communications_org_status_idx ON broker_communications (organization_id, status);
CREATE INDEX broker_communications_email_message_idx ON broker_communications (email_message_id);
-- One inbound record per synced email: re-classifying the same email
-- never creates a second row.
CREATE UNIQUE INDEX broker_communications_inbound_email_unique
  ON broker_communications (organization_id, email_message_id)
  WHERE direction = 'inbound';

-- The exceptions CHECK constraint predates unusual broker requests:
-- extend it so an escalation can be recorded as an exception.
ALTER TABLE exceptions DROP CONSTRAINT IF EXISTS exceptions_type_check;
ALTER TABLE exceptions ADD CONSTRAINT exceptions_type_check
  CHECK (type IN ('missing_field', 'duplicate_candidate', 'rate_mismatch',
    'missing_document', 'document_mismatch', 'overdue_invoice',
    'compliance_flag', 'integration_error', 'agent_error',
    'approval_rejected', 'unusual_broker_request'));

INSERT INTO permissions (key, description) VALUES
  ('communications:view', 'View broker and driver communications and history'),
  ('communications:manage', 'Classify inbound mail, prepare drafts and request communication approval')
ON CONFLICT (key) DO NOTHING;

-- Owner: both communication keys.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('communications:view', 'communications:manage')
ON CONFLICT DO NOTHING;

-- Dispatcher: both communication keys (runs loads and brokers).
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions
WHERE key IN ('communications:view', 'communications:manage')
ON CONFLICT DO NOTHING;

-- Office/AR Clerk: both communication keys (billing communications).
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key IN ('communications:view', 'communications:manage')
ON CONFLICT DO NOTHING;

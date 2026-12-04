-- 008_approvals_exceptions_notifications.sql
-- Approvals (one row per human decision, bound to a payload version),
-- exceptions, notifications.

CREATE TABLE approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('load_draft', 'invoice_draft', 'outbound_email', 'broker_communication', 'invoice_submission', 'load_change')),
  subject_id UUID NOT NULL,
  workflow_execution_id UUID REFERENCES workflow_executions (id) ON DELETE SET NULL,
  agent_execution_id UUID REFERENCES agent_executions (id) ON DELETE SET NULL,
  requested_by TEXT NOT NULL,
  payload JSONB NOT NULL,
  payload_version INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'edited', 'rejected')),
  decided_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decision TEXT,
  edits JSONB,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX approvals_organization_id_idx ON approvals (organization_id);
CREATE INDEX approvals_status_idx ON approvals (status);
CREATE INDEX approvals_subject_idx ON approvals (subject_type, subject_id);

CREATE TABLE exceptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID REFERENCES loads (id) ON DELETE SET NULL,
  invoice_id UUID REFERENCES invoices (id) ON DELETE SET NULL,
  document_id UUID REFERENCES documents (id) ON DELETE SET NULL,
  workflow_execution_id UUID REFERENCES workflow_executions (id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('missing_field', 'duplicate_candidate', 'rate_mismatch', 'missing_document', 'document_mismatch', 'overdue_invoice', 'compliance_flag', 'integration_error', 'agent_error', 'approval_rejected')),
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved', 'dismissed')),
  title TEXT NOT NULL,
  detail JSONB,
  assigned_to UUID REFERENCES users (id) ON DELETE SET NULL,
  resolved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX exceptions_organization_id_idx ON exceptions (organization_id);
CREATE INDEX exceptions_status_idx ON exceptions (status);
CREATE INDEX exceptions_type_idx ON exceptions (type);
CREATE INDEX exceptions_load_id_idx ON exceptions (load_id);
CREATE INDEX exceptions_severity_idx ON exceptions (severity);

CREATE TABLE notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  user_id UUID REFERENCES users (id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_organization_id_idx ON notifications (organization_id);
CREATE INDEX notifications_user_id_idx ON notifications (user_id);
CREATE INDEX notifications_read_at_idx ON notifications (read_at);

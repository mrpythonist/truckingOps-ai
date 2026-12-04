-- 015_approval_policies.sql
-- Configurable approval policies (v0.3.4): per organization and subject
-- type, which role must decide and after how many hours an undecided
-- approval escalates. required_role_id references a platform role
-- (roles seeded by migration 001); NULL means any user with
-- approvals:decide may decide. Timed auto-escalation is deferred
-- (no scheduler runs in Phase 2); escalation is manual via
-- POST /v1/approvals/:id/escalate until then.

CREATE TABLE approval_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('load_draft', 'invoice_draft', 'outbound_email', 'broker_communication', 'invoice_submission', 'load_change')),
  required_role_id UUID REFERENCES roles (id) ON DELETE SET NULL,
  escalation_after_hours INT CHECK (escalation_after_hours IS NULL OR escalation_after_hours > 0),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX approval_policies_org_subject_unique
  ON approval_policies (organization_id, subject_type);
CREATE INDEX approval_policies_organization_id_idx
  ON approval_policies (organization_id);

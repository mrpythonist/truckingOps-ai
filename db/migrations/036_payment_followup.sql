-- 036_payment_followup.sql
-- Payment Follow-up Agent (v0.8.0): invoice aging, outstanding-payment
-- tracking, overdue identification, payment-reminder preparation,
-- follow-up scheduling, dispute escalation, accounts-receivable
-- reporting.
--
-- A payment_followups row is a DRAFT until a human approves it in the
-- Approval Center (subject_type 'payment_followup'): approval executes
-- the send, and the send is the log-mode mailer (EMAIL_MODE 'log'
-- records the message, never sends it). A follow-up is built only from
-- real invoice facts: invoice number, balance due (total minus received
-- payments), days overdue from the real due date, load number. An
-- invoice with no due date, no balance due, or no billing email cannot
-- produce a follow-up (409) — the draft must never invent a date, an
-- amount, or a recipient.
--
-- Aging buckets (days overdue, from the real due date): 0-30, 31-45,
-- 46-60, and 60+ (more than 60 days overdue). Invoices not yet due are
-- reported separately as not_due, never inside an overdue bucket.

CREATE TABLE payment_followups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT,
  load_id UUID REFERENCES loads (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reminder', 'second_notice', 'final_notice', 'dispute_notice')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'logged',
                      'rejected', 'cancelled', 'escalated')),
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  scheduled_for DATE,
  approval_id UUID REFERENCES approvals (id) ON DELETE SET NULL,
  requested_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decided_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  logged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX payment_followups_org_invoice_idx ON payment_followups (organization_id, invoice_id);
CREATE INDEX payment_followups_org_status_idx ON payment_followups (organization_id, status);
CREATE INDEX payment_followups_scheduled_idx ON payment_followups (organization_id, scheduled_for)
  WHERE status IN ('draft', 'pending_approval', 'approved');
-- One open follow-up per invoice and kind: preparing the same reminder
-- twice never creates a second open row.
CREATE UNIQUE INDEX payment_followups_one_open_per_invoice_kind_unique
  ON payment_followups (organization_id, invoice_id, kind)
  WHERE status IN ('draft', 'pending_approval', 'approved');

-- The approvals CHECK constraint predates payment follow-ups: extend
-- it so a payment_followup approval row can be created.
ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_subject_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_subject_type_check
  CHECK (subject_type IN ('load_draft', 'invoice_draft', 'outbound_email',
    'broker_communication', 'invoice_submission', 'load_change',
    'dispatch_assignment', 'driver_message', 'payment_followup'));

-- The exceptions CHECK constraint predates payment disputes: extend it
-- so a dispute escalation can be recorded as an exception.
ALTER TABLE exceptions DROP CONSTRAINT IF EXISTS exceptions_type_check;
ALTER TABLE exceptions ADD CONSTRAINT exceptions_type_check
  CHECK (type IN ('missing_field', 'duplicate_candidate', 'rate_mismatch',
    'missing_document', 'document_mismatch', 'overdue_invoice',
    'compliance_flag', 'integration_error', 'agent_error',
    'approval_rejected', 'unusual_broker_request', 'communication_failed',
    'payment_dispute'));

INSERT INTO permissions (key, description) VALUES
  ('payments:view', 'View AR aging, overdue invoices and payment follow-ups'),
  ('payments:manage', 'Prepare payment follow-ups, request approval and escalate disputes')
ON CONFLICT (key) DO NOTHING;
-- Note: payments:view predates this version (seeded by migration 001
-- for the Office/AR Clerk); this version adds payments:manage, and
-- grants both keys to Owner and Office/AR Clerk. The Dispatcher gets
-- neither: migration 001 gives Dispatchers no payment detail.

-- Owner: both payment keys.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('payments:view', 'payments:manage')
ON CONFLICT DO NOTHING;

-- Office/AR Clerk: both payment keys (billing role).
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key IN ('payments:view', 'payments:manage')
ON CONFLICT DO NOTHING;

-- 030_invoice_submission.sql
-- Invoice submission (v0.6.5): approved invoices leave the platform
-- through authorized, tested channels only — QuickBooks (v0.6.4
-- sync), broker email, factoring, or a manual record of an outside
-- submission. Every submission is approved in the approval center
-- (subject_type `invoice_submission`) before it executes; the approval
-- never executes anything itself. A submission records how the
-- invoice actually left the platform (transport) and the external
-- reference the outside system returned, so the office can prove what
-- was sent, where, and when. Attempts are append-only: a failed
-- submission keeps its attempt history and can be retried.

CREATE TABLE invoice_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT,
  channel TEXT NOT NULL CHECK (channel IN ('quickbooks', 'email', 'factoring', 'manual')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'executing', 'submitted', 'accepted', 'rejected', 'failed', 'cancelled')),
  recipient TEXT,
  external_reference TEXT,
  factor TEXT,
  transport TEXT CHECK (transport IN ('qbo', 'log', 'smtp', 'manual')),
  approval_id UUID REFERENCES approvals (id) ON DELETE SET NULL,
  submitted_by UUID REFERENCES users (id) ON DELETE SET NULL,
  error TEXT,
  attempt_count INT NOT NULL DEFAULT 0,
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One live submission per invoice per channel: an invoice cannot be
-- submitted twice through the same channel while the first is still
-- pending, executing, or submitted. After a terminal outcome
-- (accepted, rejected, failed, cancelled) a new submission through the
-- same channel is allowed, so a failed submission can be re-requested.
CREATE UNIQUE INDEX invoice_submissions_one_live_per_channel_unique
  ON invoice_submissions (organization_id, invoice_id, channel)
  WHERE status IN ('pending', 'executing', 'submitted');
CREATE INDEX invoice_submissions_invoice_idx
  ON invoice_submissions (organization_id, invoice_id, created_at DESC);

CREATE TABLE invoice_submission_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  submission_id UUID NOT NULL REFERENCES invoice_submissions (id) ON DELETE CASCADE,
  attempt INT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('submitted', 'accepted', 'rejected', 'failed')),
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX invoice_submission_attempts_submission_idx
  ON invoice_submission_attempts (submission_id, attempt);

-- 027_invoice_readiness.sql
-- Supporting document validation (v0.6.2): before an invoice can move
-- toward submission, the platform checks the packet is complete — a
-- signed POD (or a signed BOL serving as the POD), a BOL, proof for
-- every claimed accessorial charge, a verified rate, and the billing
-- information needed to send it. A readiness run writes one
-- invoice_readiness row (a snapshot with per-requirement results) and
-- one invoice_readiness_gaps row per gap found. Gaps stay open until a
-- human resolves or dismisses them with a note; resolving a gap never
-- rewrites the run that produced it. Error gaps block submission;
-- warnings do not.

CREATE TABLE invoice_readiness (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('ready', 'blocked')),
  checks JSONB NOT NULL,
  checked_by UUID REFERENCES users (id) ON DELETE SET NULL,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX invoice_readiness_invoice_idx ON invoice_readiness (invoice_id);
CREATE INDEX invoice_readiness_current_idx
  ON invoice_readiness (invoice_id) WHERE is_current;

CREATE TABLE invoice_readiness_gaps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  readiness_id UUID NOT NULL REFERENCES invoice_readiness (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN (
    'missing_pod', 'missing_bol', 'missing_receipt', 'rate_unverified',
    'missing_information'
  )),
  severity TEXT NOT NULL CHECK (severity IN ('error', 'warning')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolution_note TEXT,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  resolved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX invoice_readiness_gaps_invoice_idx ON invoice_readiness_gaps (invoice_id);
CREATE INDEX invoice_readiness_gaps_status_idx ON invoice_readiness_gaps (status);

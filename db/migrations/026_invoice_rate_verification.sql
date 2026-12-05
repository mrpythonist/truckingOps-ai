-- 026_invoice_rate_verification.sql
-- Rate verification (v0.6.1): every invoice is compared deterministically
-- against the load's current rate confirmation. A verification run writes
-- one invoice_rate_checks row (a snapshot: the comparison, the outcome,
-- and whether it is the current check) and one invoice_rate_discrepancies
-- row per mismatch found. Discrepancies stay open until a human resolves
-- or dismisses them with a note; resolving a discrepancy never rewrites
-- the check snapshot — the next verification run is the new truth.

CREATE TABLE invoice_rate_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  rate_confirmation_id UUID NOT NULL REFERENCES rate_confirmations (id) ON DELETE RESTRICT,
  rate_confirmation_version INT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('match', 'mismatch')),
  comparison JSONB NOT NULL,
  checked_by UUID REFERENCES users (id) ON DELETE SET NULL,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX invoice_rate_checks_invoice_idx ON invoice_rate_checks (invoice_id);
CREATE INDEX invoice_rate_checks_current_idx
  ON invoice_rate_checks (invoice_id) WHERE is_current;

CREATE TABLE invoice_rate_discrepancies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  rate_check_id UUID NOT NULL REFERENCES invoice_rate_checks (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN (
    'line_haul_mismatch', 'fuel_surcharge_mismatch', 'accessorial_mismatch',
    'total_mismatch', 'extra_charge_unverified', 'deduction_unverified'
  )),
  severity TEXT NOT NULL CHECK (severity IN ('error', 'warning')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  field TEXT,
  expected_cents INT,
  actual_cents INT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolution_note TEXT,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  resolved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX invoice_rate_discrepancies_invoice_idx ON invoice_rate_discrepancies (invoice_id);
CREATE INDEX invoice_rate_discrepancies_status_idx ON invoice_rate_discrepancies (status);

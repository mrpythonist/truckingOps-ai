-- 005_billing.sql
-- Invoices, invoice line items, payments. Money is integer minor units.

CREATE TABLE invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID NOT NULL REFERENCES loads (id) ON DELETE RESTRICT,
  rate_confirmation_id UUID REFERENCES rate_confirmations (id) ON DELETE SET NULL,
  broker_id UUID REFERENCES brokers (id) ON DELETE SET NULL,
  customer_id UUID REFERENCES customers (id) ON DELETE SET NULL,
  invoice_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'submitted', 'sent', 'due', 'overdue', 'paid', 'disputed', 'void')),
  line_haul_cents INT NOT NULL,
  fuel_surcharge_cents INT NOT NULL DEFAULT 0,
  accessorial_cents INT NOT NULL DEFAULT 0,
  total_cents INT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  issue_date DATE,
  due_date DATE,
  submitted_at TIMESTAMPTZ,
  submitted_via TEXT CHECK (submitted_via IN ('quickbooks', 'email', 'factoring', 'manual')),
  external_invoice_id TEXT,
  factor_id TEXT,
  idempotency_key TEXT NOT NULL,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  approved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX invoices_org_number_unique ON invoices (organization_id, invoice_number) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX invoices_idempotency_key_unique ON invoices (idempotency_key);
CREATE INDEX invoices_organization_id_idx ON invoices (organization_id);
CREATE INDEX invoices_status_idx ON invoices (status);
CREATE INDEX invoices_load_id_idx ON invoices (load_id);
CREATE INDEX invoices_due_date_idx ON invoices (due_date);
CREATE INDEX invoices_broker_id_idx ON invoices (broker_id);

CREATE TABLE invoice_line_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('line_haul', 'fuel_surcharge', 'detention', 'lumper', 'layover', 'tonu', 'extra_stop', 'other')),
  amount_cents INT NOT NULL,
  supporting_document_id UUID REFERENCES documents (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX invoice_line_items_invoice_id_idx ON invoice_line_items (invoice_id);

CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT,
  amount_cents INT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  payment_date DATE,
  method TEXT CHECK (method IN ('ach', 'check', 'wire', 'factoring', 'quick_pay', 'other')),
  reference TEXT,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'pending', 'disputed', 'returned')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX payments_invoice_id_idx ON payments (invoice_id);
CREATE INDEX payments_payment_date_idx ON payments (payment_date);

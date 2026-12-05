-- 028_invoice_templates.sql
-- Invoice generation (v0.6.3): customer-specific invoice templates.
-- One template per customer (organization + customer unique); one
-- default template per organization (customer NULL + is_default). A
-- template carries the words on the PDF: header, footer, payment
-- instructions and notes. When no template matches, the built-in
-- default wording is used. Templates never change money: totals always
-- come from the invoice line items.

CREATE TABLE invoice_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  customer_id UUID REFERENCES customers (id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  header_text TEXT,
  footer_text TEXT,
  payment_instructions TEXT,
  notes TEXT,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX invoice_templates_org_customer_unique
  ON invoice_templates (organization_id, customer_id) WHERE customer_id IS NOT NULL;
CREATE UNIQUE INDEX invoice_templates_org_default_unique
  ON invoice_templates (organization_id) WHERE is_default AND customer_id IS NULL;

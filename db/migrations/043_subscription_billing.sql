-- Migration 043: Subscription and Billing (v0.9.2).
--
-- pricing_plans: the four tiers from PRICING_MODEL.md. Every price is
-- a HYPOTHESIS to validate with customers (see that document) — the
-- table stores the hypothesis, it does not claim market rates.
-- overage_cents_per_load starts NULL: the overage rate is set only
-- after the pilot measures cost per load (PRICING_MODEL.md §3). While
-- it is NULL, overage is reported but not charged (see
-- billing_invoices.overage_unpriced).
--
-- subscriptions gains the provider columns. provider is 'stripe_mock'
-- only: the mock adapter never calls a live provider, and real Stripe
-- keys are Aqib-only. trial_ends_at defaults to 14 days after
-- creation (a platform default, changeable by Platform Admin).
-- dunning_attempts / next_retry_at drive payment-failure handling:
-- a failed payment moves the subscription to past_due and schedules a
-- retry in 3 days; suspension after repeated failures is a manual
-- Platform Admin action, never automatic.
--
-- billing_invoices: the platform's own invoices to the customer (not
-- the carrier's invoices to brokers — those live in invoices).
-- One per subscription + period (unique index). overage_unpriced is
-- true when loads above the allowance exist but no overage rate is
-- set: the invoice then charges the subscription only, and says so.
--
-- billing_invoice_lines: one row per charge kind (subscription,
-- overage, onboarding, adjustment).
--
-- billing_payments: one row per payment attempt against a billing
-- invoice (mock provider reference; succeeded/failed/pending).
--
-- Permissions added here:
--   billing:view   — Owner, Office/AR Clerk
--   billing:manage — Owner
--
-- NOTE: keep the permissions list in sync with tests/migrations.test.ts
-- (62 permissions after this migration: 60 + billing:view +
-- billing:manage).

INSERT INTO permissions (key, description) VALUES
  ('billing:view', 'View pricing plans, subscriptions, and billing history'),
  ('billing:manage', 'Manage subscriptions and billing')
ON CONFLICT (key) DO NOTHING;

-- Owner: both keys. Office/AR Clerk: view.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('billing:view', 'billing:manage')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key = 'billing:view'
ON CONFLICT DO NOTHING;

CREATE TABLE pricing_plans (
  key TEXT PRIMARY KEY CHECK (key IN ('starter', 'growth', 'professional', 'enterprise')),
  name TEXT NOT NULL,
  monthly_price_cents INT CHECK (monthly_price_cents IS NULL OR monthly_price_cents > 0),
  loads_included INT CHECK (loads_included IS NULL OR loads_included >= 0),
  email_accounts INT CHECK (email_accounts IS NULL OR email_accounts >= 0),
  features JSONB NOT NULL DEFAULT '[]'::jsonb,
  overage_cents_per_load INT CHECK (overage_cents_per_load IS NULL OR overage_cents_per_load >= 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Prices are hypotheses from PRICING_MODEL.md (Stage 1, unvalidated).
-- Enterprise is custom: no monthly price, no fixed allowance.
INSERT INTO pricing_plans (key, name, monthly_price_cents, loads_included, email_accounts, features, overage_cents_per_load) VALUES
  ('starter', 'Starter', 19900, 100, 1,
   '["Load-to-invoice automation (Load Intake, Document Management, Invoice Automation)", "Operations intelligence: basic report", "QuickBooks Online connection", "Shared human-supervision queue", "Email support"]'::jsonb, NULL),
  ('growth', 'Growth', 49900, 300, 2,
   '["Everything in Starter", "Load tracking", "Broker communication drafts", "Samsara / Motive read-only", "Email support, 1 business day"]'::jsonb, NULL),
  ('professional', 'Professional', 99900, 750, 5,
   '["Everything in Growth", "Payment follow-up", "Compliance flags", "Priority human-supervision queue", "Email + shared channel support"]'::jsonb, NULL),
  ('enterprise', 'Enterprise', NULL, NULL, NULL,
   '["Everything in Professional", "Custom load allowance and email accounts", "Dedicated human supervision", "Named support contact", "Custom operational automation, scoped per engagement"]'::jsonb, NULL);

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'stripe_mock'
  CHECK (provider IN ('stripe_mock'));
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_customer_id TEXT;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_subscription_id TEXT;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS dunning_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;

CREATE TABLE billing_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  subscription_id UUID REFERENCES subscriptions (id) ON DELETE SET NULL,
  number TEXT NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  subtotal_cents INT NOT NULL,
  overage_cents INT NOT NULL DEFAULT 0,
  onboarding_cents INT NOT NULL DEFAULT 0,
  total_cents INT NOT NULL,
  overage_unpriced BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'issued', 'paid', 'failed', 'void')),
  due_date DATE,
  paid_at TIMESTAMPTZ,
  provider_reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX billing_invoices_org_number_unique
  ON billing_invoices (organization_id, number);
CREATE UNIQUE INDEX billing_invoices_subscription_period_unique
  ON billing_invoices (subscription_id, period_start, period_end);
CREATE INDEX billing_invoices_org_idx ON billing_invoices (organization_id);
CREATE INDEX billing_invoices_status_idx ON billing_invoices (status);

CREATE TABLE billing_invoice_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  billing_invoice_id UUID NOT NULL REFERENCES billing_invoices (id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('subscription', 'overage', 'onboarding', 'adjustment')),
  quantity NUMERIC NOT NULL,
  unit_cents INT,
  amount_cents INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX billing_invoice_lines_invoice_idx ON billing_invoice_lines (billing_invoice_id);

CREATE TABLE billing_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  billing_invoice_id UUID NOT NULL REFERENCES billing_invoices (id) ON DELETE CASCADE,
  amount_cents INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  provider_reference TEXT,
  failure_reason TEXT,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX billing_payments_invoice_idx ON billing_payments (billing_invoice_id);

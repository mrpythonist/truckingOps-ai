-- Migration 043 down: drop the billing tables and the two billing
-- permissions, and remove the provider columns from subscriptions.
-- Pricing plans, billing invoices, lines, and payment attempts are
-- lost with it.

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('billing:view', 'billing:manage')
);
DELETE FROM permissions WHERE key IN ('billing:view', 'billing:manage');
DROP TABLE IF EXISTS billing_payments;
DROP TABLE IF EXISTS billing_invoice_lines;
DROP TABLE IF EXISTS billing_invoices;
DROP TABLE IF EXISTS pricing_plans;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS provider;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS provider_customer_id;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS provider_subscription_id;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS trial_ends_at;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS cancel_at_period_end;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS cancelled_at;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS dunning_attempts;
ALTER TABLE subscriptions DROP COLUMN IF EXISTS next_retry_at;

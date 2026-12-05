-- 029_accounting_integration.sql
-- Accounting integration (v0.6.4): QuickBooks Online adapter.
-- One accounting connection per organization (QuickBooks is the first
-- provider; the tables are provider-agnostic so a second ledger can be
-- added without a new schema). OAuth tokens are stored encrypted
-- (AES-256-GCM, same pattern as integration_credentials); plaintext
-- tokens must never be written to the database, logs, or audit details.
-- Customer mappings link a platform customer to its QuickBooks
-- customer record. Invoice syncs are idempotent: one sync row per
-- (organization, invoice, connection), and a synced invoice is never
-- pushed to QuickBooks a second time. Sync runs record every attempt
-- so failures can be retried and audited.

CREATE TABLE accounting_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  provider TEXT NOT NULL DEFAULT 'quickbooks',
  status TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('disconnected', 'connected', 'error')),
  realm_id TEXT,
  company_name TEXT,
  access_token_encrypted TEXT,
  refresh_token_encrypted TEXT,
  token_expires_at TIMESTAMPTZ,
  scopes TEXT[],
  external_account_id TEXT,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX accounting_connections_org_provider_unique
  ON accounting_connections (organization_id, provider);

-- The bill-to party for a carrier invoice is usually the broker (the
-- broker pays the carrier); sometimes it is the customer (shipper).
-- A mapping therefore names a party, not a customer row: party_type
-- 'customer' (customers table) or 'broker' (brokers table), keyed by
-- party_id. No foreign key — the two party tables share the mapping.
CREATE TABLE accounting_customer_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  party_type TEXT NOT NULL DEFAULT 'customer' CHECK (party_type IN ('customer', 'broker')),
  party_id UUID NOT NULL,
  provider TEXT NOT NULL DEFAULT 'quickbooks',
  external_customer_id TEXT NOT NULL,
  external_customer_name TEXT,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX accounting_customer_mappings_org_party_provider_unique
  ON accounting_customer_mappings (organization_id, party_type, party_id, provider);

CREATE TABLE accounting_sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  connection_id UUID NOT NULL REFERENCES accounting_connections (id) ON DELETE RESTRICT,
  direction TEXT NOT NULL DEFAULT 'push' CHECK (direction IN ('push', 'pull')),
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'succeeded', 'failed')),
  invoices_attempted INT NOT NULL DEFAULT 0,
  invoices_synced INT NOT NULL DEFAULT 0,
  invoices_failed INT NOT NULL DEFAULT 0,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX accounting_sync_runs_org_idx ON accounting_sync_runs (organization_id, started_at DESC);

CREATE TABLE accounting_invoice_syncs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT,
  connection_id UUID NOT NULL REFERENCES accounting_connections (id) ON DELETE RESTRICT,
  sync_run_id UUID REFERENCES accounting_sync_runs (id) ON DELETE SET NULL,
  external_invoice_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'synced', 'failed')),
  last_error TEXT,
  attempt_count INT NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One sync row per invoice per connection: a second push of the same
-- invoice returns the existing external id instead of creating a
-- duplicate QuickBooks invoice.
CREATE UNIQUE INDEX accounting_invoice_syncs_org_invoice_connection_unique
  ON accounting_invoice_syncs (organization_id, invoice_id, connection_id);
CREATE UNIQUE INDEX accounting_invoice_syncs_idempotency_key_unique
  ON accounting_invoice_syncs (idempotency_key);

INSERT INTO permissions (key, description) VALUES
  ('accounting:view', 'View accounting connections, customer mappings and sync history'),
  ('accounting:manage', 'Connect accounting providers, map customers and sync invoices')
ON CONFLICT (key) DO NOTHING;

-- Owner: both accounting keys.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('accounting:view', 'accounting:manage')
ON CONFLICT DO NOTHING;

-- Office/AR Clerk: both accounting keys (billing role).
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key IN ('accounting:view', 'accounting:manage')
ON CONFLICT DO NOTHING;

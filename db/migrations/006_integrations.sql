-- 006_integrations.sql
-- Integrations and their encrypted credentials (kept in a separate table
-- so credential rows can have stricter access and rotation).

CREATE TABLE integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  provider TEXT NOT NULL CHECK (provider IN ('gmail', 'outlook', 'quickbooks', 'samsara', 'motive', 'webhook', 'mcleod', 'dat', 'truckstop')),
  status TEXT NOT NULL DEFAULT 'disconnected' CHECK (status IN ('connected', 'disconnected', 'error', 'needs_reauth')),
  configuration JSONB,
  last_sync_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX integrations_org_provider_unique ON integrations (organization_id, provider) WHERE deleted_at IS NULL;
CREATE INDEX integrations_organization_id_idx ON integrations (organization_id);
CREATE INDEX integrations_provider_idx ON integrations (provider);
CREATE INDEX integrations_status_idx ON integrations (status);

CREATE TABLE integration_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  integration_id UUID NOT NULL REFERENCES integrations (id) ON DELETE CASCADE,
  access_token_encrypted TEXT,
  refresh_token_encrypted TEXT,
  token_expires_at TIMESTAMPTZ,
  scopes TEXT[],
  external_account_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX integration_credentials_integration_id_idx ON integration_credentials (integration_id);

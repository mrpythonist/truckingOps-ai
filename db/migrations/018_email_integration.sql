-- 018_email_integration.sql
-- Email integration (v0.4.0): synced email messages, attachments (interim
-- local BYTEA storage; Phase 4 moves file bytes to object storage),
-- sync runs, and the integrations:view permission.
-- No live provider account is connected by this migration; rows are
-- created only by the OAuth callback or the dev/test mock provider.

CREATE TABLE email_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  integration_id UUID REFERENCES integrations (id) ON DELETE SET NULL,
  provider TEXT NOT NULL CHECK (provider IN ('gmail', 'outlook')),
  provider_message_id TEXT NOT NULL,
  thread_id TEXT,
  from_address TEXT,
  to_addresses TEXT[],
  subject TEXT,
  snippet TEXT,
  body_text TEXT,
  received_at TIMESTAMPTZ,
  classification TEXT NOT NULL DEFAULT 'unclassified'
    CHECK (classification IN ('load_related', 'rate_confirmation', 'bol', 'pod', 'invoice', 'other', 'unclassified')),
  classification_confidence NUMERIC(3, 2),
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'processed', 'duplicate', 'failed')),
  duplicate_of_id UUID REFERENCES email_messages (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX email_messages_org_provider_message_unique
  ON email_messages (organization_id, provider, provider_message_id);
CREATE INDEX email_messages_organization_id_idx ON email_messages (organization_id);
CREATE INDEX email_messages_content_hash_idx ON email_messages (organization_id, content_hash);
CREATE INDEX email_messages_classification_idx ON email_messages (classification);
CREATE INDEX email_messages_status_idx ON email_messages (status);
CREATE INDEX email_messages_received_at_idx ON email_messages (received_at);

CREATE TABLE email_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  email_message_id UUID NOT NULL REFERENCES email_messages (id) ON DELETE CASCADE,
  document_id UUID REFERENCES documents (id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  mime_type TEXT,
  size_bytes BIGINT,
  sha256 TEXT NOT NULL,
  content BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX email_attachments_message_idx ON email_attachments (email_message_id);
CREATE INDEX email_attachments_sha256_idx ON email_attachments (sha256);

CREATE TABLE email_sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  integration_id UUID REFERENCES integrations (id) ON DELETE SET NULL,
  provider TEXT NOT NULL CHECK (provider IN ('gmail', 'outlook')),
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'failed')),
  messages_fetched INT NOT NULL DEFAULT 0,
  messages_new INT NOT NULL DEFAULT 0,
  duplicates_skipped INT NOT NULL DEFAULT 0,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX email_sync_runs_organization_id_idx ON email_sync_runs (organization_id);
CREATE INDEX email_sync_runs_integration_id_idx ON email_sync_runs (integration_id);
CREATE INDEX email_sync_runs_started_at_idx ON email_sync_runs (started_at);

-- integrations:view (read-only counterpart to the existing integrations:manage).
INSERT INTO permissions (key, description) VALUES
  ('integrations:view', 'View integrations and synced email')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key = 'integrations:view'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions
WHERE key = 'integrations:view'
ON CONFLICT DO NOTHING;

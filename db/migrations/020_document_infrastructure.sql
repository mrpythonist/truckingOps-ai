-- 020_document_infrastructure.sql
-- Phase 4 v0.5.0: document version history, retention policies, and the
-- new document permissions (process / delete). The documents and
-- document_extractions tables already exist from migration 004.

-- Every re-upload of a revised file is a new version; the documents row
-- always points at the current version. Old versions stay retrievable
-- until the document is purged.
CREATE TABLE document_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  document_id UUID NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  storage_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size_bytes BIGINT,
  mime_type TEXT,
  supersede_reason TEXT,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT document_versions_document_version_unique UNIQUE (document_id, version)
);
CREATE INDEX document_versions_document_id_idx ON document_versions (document_id);
CREATE INDEX document_versions_organization_id_idx ON document_versions (organization_id);

-- Retention policies: per organization and document type ('all' covers
-- every type). retention_days counts from the document's created_at.
-- action 'soft_delete' hides the document; 'purge' removes the file
-- from storage and the row. No policy means keep indefinitely.
CREATE TABLE document_retention_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  document_type TEXT NOT NULL CHECK (document_type IN (
    'all', 'rate_confirmation', 'bol', 'pod', 'invoice', 'lumper_receipt',
    'scale_ticket', 'detention_approval', 'other'
  )),
  retention_days INTEGER NOT NULL CHECK (retention_days > 0),
  action TEXT NOT NULL DEFAULT 'soft_delete'
    CHECK (action IN ('soft_delete', 'purge')),
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT document_retention_policies_org_type_unique
    UNIQUE (organization_id, document_type)
);
CREATE INDEX document_retention_policies_organization_id_idx
  ON document_retention_policies (organization_id);

-- Current version pointer and per-document retention deadline.
ALTER TABLE documents
  ADD COLUMN current_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN retain_until TIMESTAMPTZ;

-- New permissions for Phase 4.
INSERT INTO permissions (key, description) VALUES
  ('documents:process', 'Classify, extract from and match documents'),
  ('documents:delete', 'Delete and purge documents and manage retention')
ON CONFLICT (key) DO NOTHING;

-- Owner: both new keys.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('documents:process', 'documents:delete')
ON CONFLICT DO NOTHING;

-- Dispatcher and Office/AR Clerk: process only; deletion stays Owner-only.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions
WHERE key IN ('documents:process')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key IN ('documents:process')
ON CONFLICT DO NOTHING;

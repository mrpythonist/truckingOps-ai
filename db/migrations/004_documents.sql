-- 004_documents.sql
-- Document metadata (files live in object storage) and extractions.
-- document_id FK in rate_confirmations is added here, after documents exists.

CREATE TABLE documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID REFERENCES loads (id) ON DELETE SET NULL,
  driver_id UUID REFERENCES drivers (id) ON DELETE SET NULL,
  truck_id UUID REFERENCES trucks (id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('rate_confirmation', 'bol', 'pod', 'invoice', 'lumper_receipt', 'scale_ticket', 'detention_approval', 'other')),
  original_filename TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  mime_type TEXT,
  size_bytes BIGINT,
  sha256 TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('email', 'upload', 'integration', 'driver_app')),
  source_message_id TEXT,
  malware_scan_status TEXT NOT NULL DEFAULT 'pending' CHECK (malware_scan_status IN ('pending', 'clean', 'infected', 'failed')),
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX documents_organization_id_idx ON documents (organization_id);
CREATE INDEX documents_load_id_idx ON documents (load_id);
CREATE INDEX documents_type_idx ON documents (type);
CREATE INDEX documents_sha256_idx ON documents (sha256);
CREATE INDEX documents_source_message_id_idx ON documents (source_message_id);

CREATE TABLE document_extractions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  document_id UUID NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  agent_execution_id UUID,
  extracted_data JSONB NOT NULL,
  field_confidence JSONB,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'validated', 'needs_review', 'rejected')),
  reviewed_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX document_extractions_document_id_idx ON document_extractions (document_id);
CREATE INDEX document_extractions_status_idx ON document_extractions (status);

ALTER TABLE rate_confirmations
  ADD CONSTRAINT rate_confirmations_document_id_fk
  FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE SET NULL;

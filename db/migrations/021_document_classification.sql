-- 021_document_classification.sql
-- Phase 4 v0.5.1: classification history for documents. One row per
-- classification run (rules-based, or manual correction); the latest
-- row is the current verdict and documents.type is updated to match it.
-- 'unknown' means no type reached the threshold; 'other' means the
-- document looks like a trucking document but matches no known type.

CREATE TABLE document_classifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  document_id UUID NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN (
    'rate_confirmation', 'bol', 'pod', 'invoice', 'lumper_receipt',
    'scale_ticket', 'detention_approval', 'other', 'unknown'
  )),
  confidence NUMERIC(4, 3) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  method TEXT NOT NULL CHECK (method IN ('rules', 'manual')),
  signals JSONB NOT NULL DEFAULT '[]'::jsonb,
  scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  previous_type TEXT,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX document_classifications_document_id_idx ON document_classifications (document_id);
CREATE INDEX document_classifications_organization_id_idx
  ON document_classifications (organization_id);

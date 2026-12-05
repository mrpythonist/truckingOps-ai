-- 022_document_matching.sql
-- Document-to-load matching (v0.5.3): one match row per document (a
-- document belongs to at most one load) and open discrepancy rows for
-- everything that needs a human: wrong load number, ambiguous load
-- number, duplicate document, missing signature, missing page, amount
-- mismatch, missing POD, incomplete paperwork.

CREATE TABLE document_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  document_id UUID NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  load_id UUID NOT NULL REFERENCES loads (id) ON DELETE CASCADE,
  match_method TEXT NOT NULL CHECK (match_method IN ('exact_load_number', 'manual')),
  confidence NUMERIC(4, 3) NOT NULL DEFAULT 1.0,
  matched_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT document_matches_one_per_document UNIQUE (organization_id, document_id)
);
CREATE INDEX document_matches_load_id_idx ON document_matches (load_id);

CREATE TABLE document_discrepancies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  document_id UUID REFERENCES documents (id) ON DELETE CASCADE,
  load_id UUID REFERENCES loads (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN (
    'wrong_load', 'ambiguous_load_number', 'duplicate', 'missing_signature',
    'missing_page', 'amount_mismatch', 'missing_pod', 'incomplete_paperwork'
  )),
  severity TEXT NOT NULL CHECK (severity IN ('error', 'warning')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  resolved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX document_discrepancies_org_idx ON document_discrepancies (organization_id);
CREATE INDEX document_discrepancies_load_idx ON document_discrepancies (load_id);
CREATE INDEX document_discrepancies_status_idx ON document_discrepancies (status);
CREATE INDEX document_discrepancies_document_idx ON document_discrepancies (document_id);

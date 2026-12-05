-- 024_document_collection_tasks.sql
-- Document collection automation (v0.5.4): one task per missing required
-- document on a load, with a prepared follow-up message. Messages are
-- drafts until a human approves them, and there is no mail provider
-- wired in this version, so nothing is ever sent by the system: the
-- approved message is handed to the office to send out of band.

CREATE TABLE document_collection_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID NOT NULL REFERENCES loads (id) ON DELETE CASCADE,
  discrepancy_id UUID REFERENCES document_discrepancies (id) ON DELETE SET NULL,
  document_type TEXT NOT NULL CHECK (document_type IN (
    'rate_confirmation', 'bol', 'pod', 'invoice'
  )),
  assignee_type TEXT NOT NULL CHECK (assignee_type IN ('driver', 'broker', 'office')),
  assignee_id UUID,
  assignee_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'waiting', 'completed', 'cancelled')),
  message_draft TEXT NOT NULL,
  message_status TEXT NOT NULL DEFAULT 'draft' CHECK (message_status IN ('draft', 'approved')),
  source TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'manual')),
  due_at TIMESTAMPTZ NOT NULL,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  completed_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);
CREATE INDEX document_collection_tasks_load_idx ON document_collection_tasks (load_id);
CREATE INDEX document_collection_tasks_org_idx ON document_collection_tasks (organization_id);
CREATE INDEX document_collection_tasks_status_idx ON document_collection_tasks (status);
CREATE INDEX document_collection_tasks_assignee_idx
  ON document_collection_tasks (assignee_type, assignee_id);

-- Migration 039: Natural Language Operations Assistant (v0.8.3).
--
-- assistant_queries logs every question asked: the question as asked,
-- the intent it parsed to (NULL when unsupported), the outcome status,
-- the answer JSON, and the citations (source table + row id for every
-- row the answer rests on). Nothing is ever deleted: the log is the
-- audit trail for what the assistant claimed.
--
-- Permission added here:
--   assistant:ask — Owner, Dispatcher, Office/AR Clerk, Safety
--
-- NOTE: keep the permissions list in sync with tests/migrations.test.ts
-- (54 permissions after this migration: 53 + assistant:ask).

CREATE TABLE assistant_queries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  asked_by UUID REFERENCES users (id) ON DELETE SET NULL,
  question TEXT NOT NULL,
  intent TEXT CHECK (intent IN (
    'overdue_invoices', 'outstanding_balance', 'delayed_loads',
    'missing_pod', 'load_status', 'revenue_summary', 'truck_utilization',
    'driver_documents', 'exceptions_summary', 'invoice_status'
  )),
  status TEXT NOT NULL CHECK (status IN ('answered', 'unsupported', 'rejected')),
  answer JSONB,
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX assistant_queries_organization_id_idx ON assistant_queries (organization_id);
CREATE INDEX assistant_queries_intent_idx ON assistant_queries (organization_id, intent);

INSERT INTO permissions (key, description)
VALUES ('assistant:ask', 'Ask the operations assistant natural-language questions')
ON CONFLICT (key) DO NOTHING;

-- Grants: every operational role may ask; per-intent data permission
-- gates in the service decide which questions each role may get
-- answered (for example, invoice questions need invoices:view).
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions WHERE key = 'assistant:ask'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions WHERE key = 'assistant:ask'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions WHERE key = 'assistant:ask'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000004', id FROM permissions WHERE key = 'assistant:ask'
ON CONFLICT DO NOTHING;

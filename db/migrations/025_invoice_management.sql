-- 025_invoice_management.sql
-- Invoice management (v0.6.0): per-organization invoice numbering
-- sequences and an append-only invoice history. The invoices,
-- invoice_line_items and payments tables themselves were created by
-- migration 005; this version adds the operational pieces on top:
-- sequential numbering (one sequence per organization, allocated with
-- SELECT ... FOR UPDATE so two concurrent creates can never share a
-- number), a history row for every status transition and edit, and the
-- invoices:* permission keys. One active (non-void, non-deleted)
-- invoice per load: a load is invoiced once; a void invoice frees the
-- load for a corrected re-issue.

CREATE TABLE invoice_number_sequences (
  organization_id UUID PRIMARY KEY REFERENCES organizations (id) ON DELETE RESTRICT,
  prefix TEXT NOT NULL DEFAULT 'INV',
  last_number INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE invoice_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users (id) ON DELETE SET NULL,
  actor_type TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'system', 'agent')),
  from_status TEXT,
  to_status TEXT,
  action TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX invoice_history_invoice_id_idx ON invoice_history (invoice_id);
CREATE INDEX invoice_history_org_idx ON invoice_history (organization_id);

CREATE OR REPLACE FUNCTION prevent_invoice_history_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'invoice_history is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER invoice_history_no_update BEFORE UPDATE OR DELETE ON invoice_history
  FOR EACH ROW EXECUTE FUNCTION prevent_invoice_history_mutation();

-- Line items keep their insertion order (created_at ties inside one
-- transaction, and ids are random UUIDs, so neither orders items).
ALTER TABLE invoice_line_items ADD COLUMN sequence INT NOT NULL DEFAULT 0;

-- One active invoice per load.
CREATE UNIQUE INDEX invoices_one_active_per_load_unique
  ON invoices (load_id) WHERE status <> 'void' AND deleted_at IS NULL;

INSERT INTO permissions (key, description) VALUES
  ('invoices:view', 'View invoices, line items and history'),
  ('invoices:create', 'Create invoice drafts from loads'),
  ('invoices:edit', 'Edit draft invoices and record payments'),
  ('invoices:approve', 'Approve invoice drafts and void invoices'),
  ('invoices:submit', 'Submit approved invoices through a channel')
ON CONFLICT (key) DO NOTHING;

-- Owner: all invoice keys.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('invoices:view', 'invoices:create', 'invoices:edit', 'invoices:approve', 'invoices:submit')
ON CONFLICT DO NOTHING;

-- Office/AR Clerk: all invoice keys (billing role).
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key IN ('invoices:view', 'invoices:create', 'invoices:edit', 'invoices:approve', 'invoices:submit')
ON CONFLICT DO NOTHING;

-- Dispatcher: view only; cannot create, edit, approve or submit invoices.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions
WHERE key IN ('invoices:view')
ON CONFLICT DO NOTHING;

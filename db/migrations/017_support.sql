-- 017_support.sql
-- Internal operations support (v0.3.6): customer support tickets with
-- replies, and internal notes on tenants. Tickets are created by tenant
-- users for their own organization; Platform Admins read and reply to
-- tickets from any tenant through the audited admin path. assigned_to
-- references a user (a Platform Admin is a user with the Platform Admin
-- role); it is NULL until an operator picks the ticket up.

CREATE TABLE support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  assigned_to UUID REFERENCES users (id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'waiting_customer', 'resolved', 'closed')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX support_tickets_organization_id_idx ON support_tickets (organization_id);
CREATE INDEX support_tickets_status_idx ON support_tickets (status);

CREATE TABLE support_ticket_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES support_tickets (id) ON DELETE CASCADE,
  author_id UUID REFERENCES users (id) ON DELETE SET NULL,
  author_type TEXT NOT NULL CHECK (author_type IN ('customer', 'platform_admin')),
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX support_ticket_messages_ticket_id_idx ON support_ticket_messages (ticket_id);

CREATE TABLE internal_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  author_id UUID REFERENCES users (id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX internal_notes_organization_id_idx ON internal_notes (organization_id);

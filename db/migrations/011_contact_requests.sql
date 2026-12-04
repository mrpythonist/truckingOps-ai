-- 011_contact_requests.sql
-- Public contact and demo-request form submissions from the marketing
-- site. No organization: these are pre-customer enquiries. Status is
-- worked by the internal operations console (Phase 2, v0.3.6).
-- No email is sent for a submission in Phase 2 (no mail provider is
-- wired); the request is stored and visible to Platform Admins.

CREATE TABLE contact_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type TEXT NOT NULL CHECK (type IN ('contact', 'demo')),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  company TEXT,
  fleet_size INT CHECK (fleet_size IS NULL OR fleet_size > 0),
  message TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX contact_requests_status_idx ON contact_requests (status);
CREATE INDEX contact_requests_created_at_idx ON contact_requests (created_at);

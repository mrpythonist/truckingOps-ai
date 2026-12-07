-- v0.9.4 Customer Support (Phase 8).
--
-- Knowledge base, customer feedback, and public service incidents.
-- No new permissions: KB and incident management are Platform Admin
-- work (requirePlatformAdmin); feedback is open to any authenticated
-- tenant user, like support tickets. The support_tickets.category
-- column already exists (added by migration 042); do NOT re-add it.
--
-- No seeded content: KB articles are written by a Platform Admin, and
-- incidents are created only when a real service problem happens. A
-- status page with a fake "all systems operational" history would be
-- a fabrication; an empty incidents list means no incident has been
-- recorded, nothing more.

CREATE TABLE kb_articles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general' CHECK (category IN (
    'general', 'onboarding', 'integration', 'billing', 'incident', 'feedback'
  )),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX kb_articles_status_idx ON kb_articles (status);
CREATE INDEX kb_articles_category_idx ON kb_articles (category);

CREATE TABLE customer_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('feature_request', 'bug_report', 'general')),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN (
    'new', 'reviewed', 'planned', 'shipped', 'declined'
  )),
  admin_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX customer_feedback_organization_id_idx ON customer_feedback (organization_id);
CREATE INDEX customer_feedback_status_idx ON customer_feedback (status);

CREATE TABLE service_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'investigating' CHECK (status IN (
    'investigating', 'identified', 'monitoring', 'resolved'
  )),
  severity TEXT NOT NULL DEFAULT 'minor' CHECK (severity IN ('minor', 'major', 'critical')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX service_incidents_status_idx ON service_incidents (status);
CREATE INDEX service_incidents_started_at_idx ON service_incidents (started_at DESC);

CREATE TABLE service_incident_updates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL REFERENCES service_incidents (id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  status_at_time TEXT NOT NULL CHECK (status_at_time IN (
    'investigating', 'identified', 'monitoring', 'resolved'
  )),
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX service_incident_updates_incident_id_idx ON service_incident_updates (incident_id);

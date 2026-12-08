-- v1.0.1 First Paid Pilot (Phase 10).
--
-- Prospect database: the CRM for the first paid pilot. A prospect is
-- a carrier matching the ideal customer profile
-- (docs/IDEAL_CUSTOMER_PROFILE.md), recorded by a Platform Admin
-- with a named contact, a fleet size (stated by the carrier, or
-- estimated from a public source and marked as such), and a source.
-- No prospects are seeded: a prospect row exists only because an
-- admin recorded a real carrier. No scraped lists, no purchased
-- lists, no enrichment. Prospect contact details are business
-- details entered by an admin; a prospect is deleted on request.
-- Interactions record every contact (email, call, demo, meeting,
-- note) so the pipeline and conversion rates are computed from
-- recorded stages, never from memory.

CREATE TABLE prospects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_name TEXT NOT NULL,
  contact_name TEXT,
  contact_email TEXT,
  contact_role TEXT CHECK (contact_role IS NULL OR contact_role IN ('owner', 'operations_manager', 'dispatcher', 'other')),
  fleet_size INTEGER CHECK (fleet_size IS NULL OR fleet_size > 0),
  fleet_size_source TEXT NOT NULL DEFAULT 'unknown' CHECK (fleet_size_source IN ('stated', 'estimated', 'unknown')),
  stage TEXT NOT NULL DEFAULT 'identified' CHECK (stage IN ('identified', 'contacted', 'demoed', 'pilot_offered', 'pilot_signed', 'onboarded', 'declined', 'lost')),
  stage_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT,
  notes TEXT,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX prospects_stage_idx ON prospects (stage);
CREATE INDEX prospects_company_name_idx ON prospects (company_name);

CREATE TABLE prospect_interactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prospect_id UUID NOT NULL REFERENCES prospects (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('email', 'call', 'demo', 'meeting', 'note')),
  summary TEXT NOT NULL,
  outcome TEXT,
  recorded_by UUID REFERENCES users (id) ON DELETE SET NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX prospect_interactions_prospect_id_idx ON prospect_interactions (prospect_id);

-- v1.4.0 Voice and Communication Operations (Phase 11).
--
-- Approved voice workflows and call records. This is call
-- record-keeping, not a telephony integration: there is no live voice
-- provider (no account, no phone numbers, no calls placed by the
-- platform). A call record is entered by staff after a call, or by an
-- approved workflow run, and the compliance rule is enforced in the
-- service: a summary may only be stored when consent was recorded.
-- Outcomes are tracked per call so follow-up and escalation are
-- visible instead of assumed.

CREATE TABLE voice_workflows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('driver_call', 'broker_call', 'general')),
  script JSONB NOT NULL DEFAULT '{}',
  guardrails TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
  approved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE voice_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  workflow_id UUID REFERENCES voice_workflows (id) ON DELETE SET NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  party_type TEXT NOT NULL CHECK (party_type IN ('driver', 'broker', 'other')),
  party_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  consent_recorded BOOLEAN NOT NULL DEFAULT FALSE,
  consent_method TEXT NOT NULL DEFAULT 'none' CHECK (consent_method IN ('verbal', 'written', 'none')),
  summary TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('resolved', 'follow_up', 'escalated', 'no_answer', 'voicemail', 'other')),
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  load_id UUID REFERENCES loads (id) ON DELETE SET NULL,
  recorded_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX voice_calls_organization_id_idx ON voice_calls (organization_id);
CREATE INDEX voice_calls_workflow_id_idx ON voice_calls (workflow_id);
CREATE INDEX voice_calls_load_id_idx ON voice_calls (load_id);
CREATE INDEX voice_calls_outcome_idx ON voice_calls (organization_id, outcome);

-- Seed: the two standard workflows, approved as design content (the
-- same pattern as the seeded agent catalog). A Platform Admin can
-- retire them; no call has ever used them until staff record one.
INSERT INTO voice_workflows (key, name, purpose, script, guardrails, status) VALUES
  ('driver_check_in', 'Driver Check-In', 'driver_call',
   '{"greeting": "Hello, this is TruckingOps calling on behalf of your carrier about load {load_number}.", "steps": ["Confirm the driver identity", "Ask for current location and status", "Ask for the updated ETA", "Ask whether anything is needed (fuel, rest, assistance)", "Confirm the next check-in time"]}'::jsonb,
   'Never ask a driver to drive beyond legal hours. Never request a commitment the carrier has not approved. If the driver reports an emergency, escalate to a human immediately and end the call.',
   'approved'),
  ('broker_status_update', 'Broker Status Update', 'broker_call',
   '{"greeting": "Hello, this is TruckingOps calling on behalf of the carrier about load {load_number}.", "steps": ["Confirm the broker and the load", "Give the current status and ETA from the tracking record", "Report any delay with the reason from the load record", "Ask whether the broker needs anything else", "Confirm the update in writing after the call"]}'::jsonb,
   'Only report what the load and tracking records show. Never commit to a new time, rate, or condition — that needs human approval. If the broker disputes the rate or the load, escalate to a human and do not negotiate.',
   'approved');

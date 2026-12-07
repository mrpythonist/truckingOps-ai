-- Migration 042: Service Management (v0.9.1).
--
-- service_configs: one managed-service configuration per organisation.
-- Defaults come from the subscription plan when the row is created
-- (Starter/Growth: shared queue; Professional: priority; Enterprise:
-- dedicated) — see services/serviceManagementService.ts. The tenant
-- reads its own config; only a Platform Admin changes it.
--
-- supervision_assignments: internal operations work — an exception,
-- approval, support ticket, follow-up, compliance task, load, or
-- invoice that needs a human operator. One open assignment per
-- subject (partial unique index); creating a second returns the
-- existing one instead of a duplicate. Status machine:
-- pending -> assigned -> in_progress -> resolved (pending may also
-- go straight to in_progress or resolved). Resolved is terminal.
--
-- sla_events: one row per organisation + subject + kind ('response'
-- or 'resolution'). target_at comes from the service config's SLA
-- hours counted from the subject's creation time. Status is 'open'
-- until the response/resolution time is recorded (then 'met' if inside
-- the target, 'breached' if past it) or the clock runs past the
-- target with nothing recorded (then 'breached' with breached_at set).
-- Breach is a fact about the clock, never a punishment: the row stays
-- until the work is done.
--
-- Permissions added here:
--   service:view   — Owner, Office/AR Clerk
--   service:manage — Platform Admin
--
-- NOTE: keep the permissions list in sync with tests/migrations.test.ts
-- (60 permissions after this migration: 58 + service:view +
-- service:manage).

INSERT INTO permissions (key, description) VALUES
  ('service:view', 'View the managed-service configuration, supervision queue and SLA status'),
  ('service:manage', 'Manage service configurations and supervision assignments')
ON CONFLICT (key) DO NOTHING;

-- Owner, Office/AR Clerk: view.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key = 'service:view'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key = 'service:view'
ON CONFLICT DO NOTHING;

-- Platform Admin: manage.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000005', id FROM permissions
WHERE key = 'service:manage'
ON CONFLICT DO NOTHING;

CREATE TABLE service_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  supervision_queue TEXT NOT NULL DEFAULT 'shared'
    CHECK (supervision_queue IN ('shared', 'priority', 'dedicated')),
  sla_response_hours INT NOT NULL DEFAULT 24 CHECK (sla_response_hours > 0),
  sla_resolution_hours INT NOT NULL DEFAULT 72 CHECK (sla_resolution_hours > 0),
  escalation_contact_email TEXT,
  notes TEXT,
  updated_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX service_configs_org_unique ON service_configs (organization_id);

-- Support tickets gain a category so the support history (this
-- version) and the support center (v0.9.4) can tell onboarding help
-- from integration troubleshooting from a general question.
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS category TEXT
  CHECK (category IS NULL OR category IN (
    'general', 'onboarding', 'integration', 'billing', 'incident', 'feedback'
  ));

CREATE TABLE supervision_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  subject_type TEXT NOT NULL CHECK (subject_type IN (
    'exception', 'approval', 'support_ticket', 'payment_followup',
    'compliance_task', 'load', 'invoice'
  )),
  subject_id UUID NOT NULL,
  queue TEXT NOT NULL DEFAULT 'shared'
    CHECK (queue IN ('shared', 'priority', 'dedicated')),
  assigned_to UUID REFERENCES users (id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'assigned', 'in_progress', 'resolved')),
  notes TEXT,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX supervision_assignments_one_open_per_subject
  ON supervision_assignments (organization_id, subject_type, subject_id)
  WHERE status IN ('pending', 'assigned', 'in_progress');
CREATE INDEX supervision_assignments_org_idx ON supervision_assignments (organization_id);
CREATE INDEX supervision_assignments_status_idx ON supervision_assignments (status);
CREATE INDEX supervision_assignments_queue_idx ON supervision_assignments (queue);

CREATE TABLE sla_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  subject_type TEXT NOT NULL CHECK (subject_type IN (
    'exception', 'approval', 'support_ticket', 'payment_followup',
    'compliance_task', 'load', 'invoice'
  )),
  subject_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('response', 'resolution')),
  target_at TIMESTAMPTZ NOT NULL,
  breached_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'met', 'breached')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sla_events_org_subject_kind_unique
  ON sla_events (organization_id, subject_type, subject_id, kind);
CREATE INDEX sla_events_org_idx ON sla_events (organization_id);
CREATE INDEX sla_events_status_idx ON sla_events (status);

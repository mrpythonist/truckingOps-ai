-- Migration 041: Customer Onboarding (v0.9.0).
--
-- onboarding_checklists: one per organisation. Status is 'pending'
-- until the first step is done, 'in_progress' while steps remain, and
-- 'complete' only when the readiness_review step is completed. The
-- organisation's onboarding_status column (migration 001) mirrors it.
--
-- onboarding_checklist_items: the nine onboarding steps. A step is
-- 'pending' until completed against live data (the service checks the
-- real tables — organisation profile, fleet rows, integrations,
-- organisation_agents, approval_policies, sync runs — before it marks
-- a step complete). Three steps may be skipped with a note
-- (user_invitations, integration_onboarding, initial_data_sync);
-- skipped counts as done for the readiness review. 'registration' is
-- complete from the moment the checklist is created: the organisation
-- exists because it registered.
--
-- user_invitations: email invitations to join an organisation. The
-- token is stored as a SHA-256 hash (never the raw token) and expires
-- after 7 days. Accepting creates the user with status 'active' and
-- email_verified_at set — the token proves control of the inbox.
-- Invitation emails go through the log-mode mailer (EMAIL_MODE=log):
-- logged, never sent; no mail provider is wired.
--
-- Permissions added here:
--   onboarding:view   — Owner, Dispatcher, Office/AR Clerk, Safety
--   onboarding:manage — Owner
--
-- NOTE: keep the permissions list in sync with tests/migrations.test.ts
-- (58 permissions after this migration: 56 + onboarding:view +
-- onboarding:manage).

INSERT INTO permissions (key, description) VALUES
  ('onboarding:view', 'View the onboarding checklist and invitations'),
  ('onboarding:manage', 'Complete onboarding steps and invite users')
ON CONFLICT (key) DO NOTHING;

-- Owner: both keys.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('onboarding:view', 'onboarding:manage')
ON CONFLICT DO NOTHING;

-- Dispatcher, Office/AR Clerk, Safety: view only.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions
WHERE key = 'onboarding:view'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key = 'onboarding:view'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000004', id FROM permissions
WHERE key = 'onboarding:view'
ON CONFLICT DO NOTHING;

CREATE TABLE onboarding_checklists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'in_progress', 'complete')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX onboarding_checklists_org_unique
  ON onboarding_checklists (organization_id);

CREATE TABLE onboarding_checklist_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  checklist_id UUID NOT NULL REFERENCES onboarding_checklists (id) ON DELETE CASCADE,
  step_key TEXT NOT NULL CHECK (step_key IN (
    'registration', 'organization_setup', 'fleet_setup',
    'user_invitations', 'integration_onboarding', 'agent_configuration',
    'approval_policy_setup', 'initial_data_sync', 'readiness_review'
  )),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'complete', 'skipped')),
  completed_by UUID REFERENCES users (id) ON DELETE SET NULL,
  completed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX onboarding_checklist_items_checklist_step_unique
  ON onboarding_checklist_items (checklist_id, step_key);
CREATE INDEX onboarding_checklist_items_checklist_idx
  ON onboarding_checklist_items (checklist_id);

CREATE TABLE user_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  email CITEXT NOT NULL,
  role_id UUID NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  token_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'expired', 'revoked')),
  expires_at TIMESTAMPTZ NOT NULL,
  invited_by UUID REFERENCES users (id) ON DELETE SET NULL,
  accepted_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX user_invitations_token_hash_unique ON user_invitations (token_hash);
CREATE INDEX user_invitations_org_idx ON user_invitations (organization_id);
CREATE INDEX user_invitations_email_idx ON user_invitations (organization_id, email);

-- v1.7.0 Enterprise Readiness (Phase 11).
--
-- Advanced organization controls (enterprise_settings), enterprise
-- permissions (enterprise:view / enterprise:manage, Owner only),
-- custom integration support (custom_integrations), enterprise
-- onboarding plans (enterprise_onboarding_plans), and compliance
-- readiness assessments (compliance_assessments).
--
-- A compliance readiness assessment is a checklist against a
-- framework's controls, computed from live platform data where
-- possible and marked honestly otherwise. It is NOT a certification,
-- an audit, or a claim of compliance — the assessment says which
-- controls are met, partial, not met, or not assessed, with the
-- evidence for each. Nothing here certifies anything.
--
-- Custom integrations store a secret *reference* (e.g. a vault path),
-- never a secret value. The platform holds no customer secrets for
-- custom integrations.

INSERT INTO permissions (key, description) VALUES
  ('enterprise:view', 'View enterprise settings, audit logs, onboarding plans and compliance assessments'),
  ('enterprise:manage', 'Manage enterprise settings, custom integrations, onboarding plans and compliance assessments')
ON CONFLICT (key) DO NOTHING;

-- Owner: both keys.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('enterprise:view', 'enterprise:manage')
ON CONFLICT DO NOTHING;

-- NOTE: keep the permissions list in sync with tests/migrations.test.ts
-- (66 permissions after this migration: 64 + enterprise:view +
-- enterprise:manage).

CREATE TABLE enterprise_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL UNIQUE REFERENCES organizations (id) ON DELETE RESTRICT,
  data_retention_days INTEGER CHECK (data_retention_days IS NULL OR (data_retention_days BETWEEN 30 AND 2555)),
  session_timeout_minutes INTEGER CHECK (session_timeout_minutes IS NULL OR (session_timeout_minutes BETWEEN 15 AND 1440)),
  require_mfa_for_roles JSONB NOT NULL DEFAULT '[]',
  allowed_ip_ranges JSONB NOT NULL DEFAULT '[]',
  custom_branding JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE custom_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  provider_key TEXT NOT NULL,
  base_url TEXT NOT NULL,
  auth_type TEXT NOT NULL CHECK (auth_type IN ('none', 'api_key', 'bearer', 'basic')),
  secret_ref TEXT,
  status TEXT NOT NULL DEFAULT 'not_tested' CHECK (status IN ('not_tested', 'ok', 'failed')),
  last_tested_at TIMESTAMPTZ,
  last_test_status TEXT CHECK (last_test_status IS NULL OR last_test_status IN ('ok', 'failed')),
  last_test_error TEXT,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX custom_integrations_org_provider_unique
  ON custom_integrations (organization_id, provider_key);
CREATE INDEX custom_integrations_organization_id_idx
  ON custom_integrations (organization_id);

CREATE TABLE enterprise_onboarding_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL UNIQUE REFERENCES organizations (id) ON DELETE RESTRICT,
  plan TEXT NOT NULL DEFAULT 'standard' CHECK (plan IN ('standard', 'enterprise')),
  assigned_success_manager UUID REFERENCES users (id) ON DELETE SET NULL,
  kickoff_date DATE,
  target_go_live_date DATE,
  milestones JSONB NOT NULL DEFAULT '[]',
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE compliance_assessments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  framework TEXT NOT NULL CHECK (framework IN ('soc2', 'iso27001', 'gdpr', 'hipaa')),
  status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started', 'in_progress', 'ready', 'gaps_found')),
  controls JSONB NOT NULL DEFAULT '[]',
  assessed_by UUID REFERENCES users (id) ON DELETE SET NULL,
  assessed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX compliance_assessments_organization_id_idx
  ON compliance_assessments (organization_id);
CREATE INDEX compliance_assessments_framework_idx
  ON compliance_assessments (framework);

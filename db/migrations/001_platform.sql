-- 001_platform.sql
-- Platform and tenancy: organizations, users, roles, permissions,
-- role_permissions, audit_logs, plus auth token tables and idempotency keys.
-- Seeds: platform roles, permission keys, role-permission matrix.
-- Audit log is append-only, enforced by a trigger (no UPDATE/DELETE).

CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  legal_name TEXT,
  mc_number TEXT,
  dot_number TEXT,
  address JSONB,
  phone TEXT,
  email TEXT,
  timezone TEXT NOT NULL DEFAULT 'America/Chicago',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'cancelled')),
  onboarding_status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX organizations_mc_number_unique ON organizations (mc_number) WHERE mc_number IS NOT NULL;
CREATE UNIQUE INDEX organizations_dot_number_unique ON organizations (dot_number) WHERE dot_number IS NOT NULL;
CREATE INDEX organizations_status_idx ON organizations (status);

CREATE TABLE roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX roles_org_name_unique ON roles (organization_id, name) WHERE organization_id IS NOT NULL;
CREATE UNIQUE INDEX roles_platform_name_unique ON roles (name) WHERE organization_id IS NULL;

CREATE TABLE permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE role_permissions (
  role_id UUID NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES permissions (id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  email CITEXT NOT NULL,
  password_hash TEXT NOT NULL,
  first_name TEXT,
  last_name TEXT,
  role_id UUID NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'suspended')),
  email_verified_at TIMESTAMPTZ,
  totp_secret TEXT,
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX users_org_email_unique ON users (organization_id, email) WHERE deleted_at IS NULL;
CREATE INDEX users_organization_id_idx ON users (organization_id);
CREATE INDEX users_email_idx ON users (email);

-- Refresh tokens: opaque tokens, stored as a SHA-256 hash, rotated on use.
CREATE TABLE refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_user_id_idx ON refresh_tokens (user_id);
CREATE INDEX refresh_tokens_token_hash_idx ON refresh_tokens (token_hash);

-- Email verification tokens: single-use, hashed, 24h expiry.
CREATE TABLE email_verification_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX email_verification_tokens_user_id_idx ON email_verification_tokens (user_id);

-- Password reset tokens: single-use, hashed, 1h expiry.
CREATE TABLE password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX password_reset_tokens_user_id_idx ON password_reset_tokens (user_id);

-- Idempotency keys: scoped per organization, response stored for replay.
CREATE TABLE idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INT NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idempotency_keys_org_key_unique ON idempotency_keys (organization_id, key);

-- Audit log: append-only. No updates, no deletes through the application.
CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations (id) ON DELETE SET NULL,
  user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'system', 'admin')),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  subject_type TEXT,
  subject_id UUID,
  details JSONB,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_organization_id_idx ON audit_logs (organization_id);
CREATE INDEX audit_logs_actor_id_idx ON audit_logs (actor_id);
CREATE INDEX audit_logs_action_idx ON audit_logs (action);
CREATE INDEX audit_logs_subject_idx ON audit_logs (subject_type, subject_id);
CREATE INDEX audit_logs_created_at_idx ON audit_logs (created_at DESC);

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

-- Seed: platform roles.
INSERT INTO roles (id, organization_id, name, description) VALUES
  ('00000000-0000-0000-0000-000000000001', NULL, 'Owner', 'Owns the organization; full access within the tenant.'),
  ('00000000-0000-0000-0000-000000000002', NULL, 'Dispatcher', 'Runs loads and drivers; cannot approve invoices or see payment detail.'),
  ('00000000-0000-0000-0000-000000000003', NULL, 'Office/AR Clerk', 'Billing, invoicing and receivables.'),
  ('00000000-0000-0000-0000-000000000004', NULL, 'Safety', 'Compliance flags and driver qualification; no financial surfaces.'),
  ('00000000-0000-0000-0000-000000000005', NULL, 'Platform Admin', 'TruckingOps internal operator; tenant data only via the audited admin path.');

-- Seed: permission keys.
INSERT INTO permissions (key, description) VALUES
  ('loads:view', 'View loads'),
  ('loads:create', 'Create loads'),
  ('loads:edit', 'Edit loads'),
  ('loads:approve', 'Approve load drafts'),
  ('invoices:view', 'View invoices'),
  ('invoices:create', 'Create invoices'),
  ('invoices:approve', 'Approve invoice drafts'),
  ('invoices:submit', 'Submit invoices to a broker, QuickBooks or factoring'),
  ('payments:view', 'View payments'),
  ('payments:record', 'Record payments'),
  ('drivers:view', 'View drivers'),
  ('drivers:manage', 'Manage drivers'),
  ('trucks:view', 'View trucks and trailers'),
  ('trucks:manage', 'Manage trucks and trailers'),
  ('brokers:view', 'View brokers and customers'),
  ('brokers:manage', 'Manage brokers and customers'),
  ('documents:view', 'View documents'),
  ('documents:upload', 'Upload documents'),
  ('integrations:manage', 'Connect and disconnect integrations'),
  ('agents:view', 'View agents and their executions'),
  ('agents:configure', 'Configure agents'),
  ('approvals:view', 'View pending approvals'),
  ('approvals:decide', 'Decide approvals'),
  ('users:manage', 'Manage users and roles in the organization'),
  ('organization:manage', 'Manage the organization profile'),
  ('audit:view', 'View the audit log'),
  ('compliance:view', 'View compliance flags'),
  ('admin:tenants:view', 'Platform admin: view tenants through the audited admin path'),
  ('admin:tenants:manage', 'Platform admin: manage tenants');

-- Seed: role-permission matrix (see docs/PERMISSION_MATRIX.md).
-- Owner: every permission except the platform-admin ones.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key NOT LIKE 'admin:%';

-- Dispatcher: operations, no financial approval, no payment detail.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions
WHERE key IN ('loads:view', 'loads:create', 'loads:edit', 'drivers:view',
  'trucks:view', 'brokers:view', 'documents:view', 'documents:upload',
  'agents:view', 'approvals:view', 'compliance:view');

-- Office/AR Clerk: billing and receivables, including invoice approval.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000003', id FROM permissions
WHERE key IN ('loads:view', 'invoices:view', 'invoices:create', 'invoices:approve',
  'invoices:submit', 'payments:view', 'payments:record', 'brokers:view',
  'brokers:manage', 'documents:view', 'documents:upload', 'agents:view',
  'approvals:view', 'approvals:decide', 'audit:view');

-- Safety: compliance and driver qualification only.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000004', id FROM permissions
WHERE key IN ('drivers:view', 'trucks:view', 'documents:view',
  'compliance:view', 'agents:view', 'approvals:view');

-- Platform Admin: admin path only; no tenant business permissions by default.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000005', id FROM permissions
WHERE key IN ('admin:tenants:view', 'admin:tenants:manage', 'audit:view');

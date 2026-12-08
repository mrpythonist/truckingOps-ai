-- v1.2.0 Advanced TMS Ecosystem (Phase 11).
--
-- Adapter registry, synchronization monitoring, and standardized
-- integration onboarding. The registry describes what exists: Gmail
-- and Outlook are active (OAuth + mock provider implemented);
-- QuickBooks, Samsara, and Motive are beta (adapters implemented,
-- live production use not verified — QBO production review and
-- per-customer tokens still open); McLeod, DAT, and Truckstop are
-- planned (partnership-gated, no code, no credentials). Sync runs are
-- records of real synchronizations, recorded by the tenant or the
-- integration worker; health is computed from those records, never
-- asserted. Onboarding steps are a standard process checklist per
-- adapter; completing a step records that a human did it.

CREATE TABLE integration_adapters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('email', 'accounting', 'telematics', 'tms', 'webhook', 'other')),
  capability TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('active', 'beta', 'planned', 'retired')),
  config_schema JSONB NOT NULL DEFAULT '{}',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE integration_sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  adapter_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'partial', 'failed')),
  records_synced INTEGER NOT NULL DEFAULT 0 CHECK (records_synced >= 0),
  records_failed INTEGER NOT NULL DEFAULT 0 CHECK (records_failed >= 0),
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX integration_sync_runs_org_adapter_idx
  ON integration_sync_runs (organization_id, adapter_key, started_at DESC);

CREATE TABLE integration_onboarding_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  adapter_key TEXT NOT NULL,
  step_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done', 'skipped')),
  completed_by UUID REFERENCES users (id) ON DELETE SET NULL,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX integration_onboarding_steps_org_adapter_step_unique
  ON integration_onboarding_steps (organization_id, adapter_key, step_key);
CREATE INDEX integration_onboarding_steps_org_adapter_idx
  ON integration_onboarding_steps (organization_id, adapter_key);

-- Seed the registry from the honest state in INTEGRATION_GUIDE.md.
INSERT INTO integration_adapters (key, provider, category, capability, status, notes) VALUES
  ('gmail', 'Gmail', 'email', 'Read load-related mail and attachments; send approved broker communications and invoice submissions.', 'active',
   'OAuth + mock provider implemented. Restricted scopes need Google verification and a CASA assessment before live use.'),
  ('outlook', 'Outlook', 'email', 'Read load-related mail and attachments; send approved broker communications and invoice submissions.', 'active',
   'Microsoft Graph / Outlook implemented. Shared mailboxes supported; in-place archive mailboxes are not.'),
  ('quickbooks', 'QuickBooks Online', 'accounting', 'Push approved invoices into the customer QuickBooks company; read invoice and payment status.', 'beta',
   'Adapter implemented; sandbox is the default. Intuit production-app review is not verified — do not promise a launch date.'),
  ('samsara', 'Samsara', 'telematics', 'Read-only vehicle location, trip status, and HOS signals for tracking and compliance flags.', 'beta',
   'Tracking adapter implemented. Each customer needs a Samsara account and a scoped token; no live customer use verified.'),
  ('motive', 'Motive', 'telematics', 'Read-only vehicle location, trip status, and HOS signals for tracking and compliance flags.', 'beta',
   'Tracking adapter implemented. OAuth or API key per customer; no live customer use verified.'),
  ('webhook', 'Inbound webhooks', 'webhook', 'Receive tracking and document webhooks from customer systems, signature-checked before processing.', 'active',
   'Signature validation is enforced; unsigned or invalidly signed webhooks are rejected and logged.'),
  ('mcleod', 'McLeod', 'tms', 'TMS data exchange (loads, dispatch, settlement) once a partnership exists.', 'planned',
   'Partnership or contract gated. No code, no credentials. Requires a sponsoring design-partner customer and a commercial agreement.'),
  ('dat', 'DAT', 'tms', 'Load-board data exchange once a partnership exists.', 'planned',
   'Partnership or contract gated. No code, no credentials. Requires a sponsoring design-partner customer and a commercial agreement.'),
  ('truckstop', 'Truckstop', 'tms', 'Load-board data exchange once a partnership exists.', 'planned',
   'Partnership or contract gated. No code, no credentials. Requires a sponsoring design-partner customer and a commercial agreement.');

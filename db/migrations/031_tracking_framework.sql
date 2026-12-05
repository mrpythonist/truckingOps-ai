-- 031_tracking_framework.sql
-- Tracking Integration Framework (v0.7.0): Samsara + Motive adapters,
-- encrypted provider credentials, sync runs, vehicle positions, events.
--
-- No live provider account is connected by this migration alone: a
-- connection stores only credentials the customer supplies, and sync
-- runs against the provider only when a connection exists. Positions
-- are stored per organization and per vehicle; a position is never
-- treated as proof of a pickup/delivery on its own (v0.7.1 decides
-- that from positions + load stops + check-ins).

CREATE TABLE tracking_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  provider TEXT NOT NULL CHECK (provider IN ('samsara', 'motive')),
  auth_type TEXT NOT NULL CHECK (auth_type IN ('api_key', 'oauth')),
  -- Encrypted with AES-256-GCM (cryptoService); never plaintext.
  api_key_encrypted TEXT,
  access_token_encrypted TEXT,
  refresh_token_encrypted TEXT,
  token_expires_at TIMESTAMPTZ,
  -- Non-secret provider identity (Samsara: none; Motive: company id).
  external_account_id TEXT,
  status TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('connected', 'disconnected', 'error', 'needs_reauth')),
  last_sync_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX tracking_connections_org_provider_unique
  ON tracking_connections (organization_id, provider) WHERE deleted_at IS NULL;
CREATE INDEX tracking_connections_organization_id_idx ON tracking_connections (organization_id);

CREATE TABLE tracking_sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  connection_id UUID NOT NULL REFERENCES tracking_connections (id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'succeeded', 'failed')),
  vehicles_seen INT NOT NULL DEFAULT 0,
  positions_stored INT NOT NULL DEFAULT 0,
  events_stored INT NOT NULL DEFAULT 0,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX tracking_sync_runs_connection_id_idx ON tracking_sync_runs (connection_id);
CREATE INDEX tracking_sync_runs_organization_id_idx ON tracking_sync_runs (organization_id);

-- One row per vehicle position sample. A position is a provider fact
-- (latitude/longitude/speed/heading at a provider timestamp), not a
-- load event: linking a position to a load happens in v0.7.1.
CREATE TABLE tracking_positions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  connection_id UUID NOT NULL REFERENCES tracking_connections (id) ON DELETE RESTRICT,
  vehicle_external_id TEXT NOT NULL,
  vehicle_name TEXT,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  speed_mph DOUBLE PRECISION,
  heading_degrees DOUBLE PRECISION,
  recorded_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  raw JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX tracking_positions_org_vehicle_recorded_idx
  ON tracking_positions (organization_id, vehicle_external_id, recorded_at DESC);
CREATE INDEX tracking_positions_connection_id_idx ON tracking_positions (connection_id);

-- Deduplicated provider events (one row per provider event id). The
-- unique index is the duplicate guard: a provider re-delivering the
-- same event never creates a second row.
CREATE TABLE tracking_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  connection_id UUID NOT NULL REFERENCES tracking_connections (id) ON DELETE RESTRICT,
  provider_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  vehicle_external_id TEXT,
  load_id UUID REFERENCES loads (id) ON DELETE SET NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tracking_events_org_connection_provider_event_unique
  ON tracking_events (organization_id, connection_id, provider_event_id);
CREATE INDEX tracking_events_load_id_idx ON tracking_events (load_id);
CREATE INDEX tracking_events_organization_id_idx ON tracking_events (organization_id);

INSERT INTO permissions (key, description) VALUES
  ('tracking:view', 'View tracking connections, sync runs, positions and events'),
  ('tracking:manage', 'Connect tracking providers and run tracking syncs')
ON CONFLICT (key) DO NOTHING;

-- Owner: both tracking keys.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('tracking:view', 'tracking:manage')
ON CONFLICT DO NOTHING;

-- Dispatcher: both tracking keys (runs loads and drivers).
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions
WHERE key IN ('tracking:view', 'tracking:manage')
ON CONFLICT DO NOTHING;

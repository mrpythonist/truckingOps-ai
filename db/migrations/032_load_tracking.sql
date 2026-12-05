-- 032_load_tracking.sql
-- Load Tracking Agent (v0.7.1): per-load tracking state and alerts.
--
-- A load_tracking row links a load to one provider vehicle. An ETA is
-- stored only from a real source (provider payload or a dispatcher-set
-- manual ETA) and is never invented: eta_source 'none' means no ETA
-- exists, and a provider ETA is unusable once the last position is
-- stale (see services/loadTrackingService.ts). Alerts are deduplicated:
-- one open alert per (load, type); re-evaluation never creates a
-- second open alert of the same type.

CREATE TABLE load_tracking (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID NOT NULL REFERENCES loads (id) ON DELETE CASCADE,
  vehicle_external_id TEXT NOT NULL,
  connection_id UUID REFERENCES tracking_connections (id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'unlinked'
    CHECK (status IN ('unlinked', 'monitoring', 'no_data', 'exception', 'delivered', 'completed')),
  last_latitude DOUBLE PRECISION,
  last_longitude DOUBLE PRECISION,
  last_position_at TIMESTAMPTZ,
  last_check_in_at TIMESTAMPTZ,
  eta_at TIMESTAMPTZ,
  eta_source TEXT NOT NULL DEFAULT 'none'
    CHECK (eta_source IN ('none', 'provider', 'manual')),
  eta_stale BOOLEAN NOT NULL DEFAULT FALSE,
  delay_minutes INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX load_tracking_org_load_unique ON load_tracking (organization_id, load_id);
CREATE INDEX load_tracking_vehicle_idx ON load_tracking (organization_id, vehicle_external_id);

CREATE TABLE tracking_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID NOT NULL REFERENCES loads (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('missing_checkin', 'delay', 'eta_stale', 'no_data', 'exception')),
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'acknowledged', 'resolved')),
  source TEXT NOT NULL DEFAULT 'load_tracking_agent',
  acknowledged_by UUID REFERENCES users (id) ON DELETE SET NULL,
  acknowledged_at TIMESTAMPTZ,
  resolved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX tracking_alerts_org_load_status_idx
  ON tracking_alerts (organization_id, load_id, status);
-- One open alert per (load, type): re-evaluation updates, never duplicates.
CREATE UNIQUE INDEX tracking_alerts_open_unique
  ON tracking_alerts (organization_id, load_id, type) WHERE status IN ('open', 'acknowledged');

-- v1.3.0 Advanced Dispatch Operations (Phase 11).
--
-- Configurable dispatch optimization and operational conflict
-- detection. A dispatch profile holds the scoring knobs an
-- organization tunes (penalties per live load, for no trailer, for
-- an unknown trailer type; the live-load cap; whether a trailer is
-- required; how many recommendations to return). No profile row means
-- the defaults — the scoring from v0.7.2, unchanged. Conflicts are
-- detected from real rows (live loads, drivers, equipment) and
-- recorded open until a human resolves them; the scan is idempotent
-- (an open conflict for the same organization, type, load, driver,
-- and truck is not duplicated).

CREATE TABLE dispatch_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL UNIQUE REFERENCES organizations (id) ON DELETE RESTRICT,
  live_load_penalty INTEGER NOT NULL DEFAULT 10 CHECK (live_load_penalty BETWEEN 0 AND 50),
  no_trailer_penalty INTEGER NOT NULL DEFAULT 10 CHECK (no_trailer_penalty BETWEEN 0 AND 50),
  unknown_trailer_penalty INTEGER NOT NULL DEFAULT 10 CHECK (unknown_trailer_penalty BETWEEN 0 AND 50),
  max_live_loads_per_driver INTEGER NOT NULL DEFAULT 3 CHECK (max_live_loads_per_driver BETWEEN 1 AND 10),
  require_trailer BOOLEAN NOT NULL DEFAULT FALSE,
  max_recommendations INTEGER NOT NULL DEFAULT 5 CHECK (max_recommendations BETWEEN 1 AND 20),
  updated_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE dispatch_conflicts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID REFERENCES loads (id) ON DELETE SET NULL,
  driver_id UUID REFERENCES drivers (id) ON DELETE SET NULL,
  truck_id UUID REFERENCES trucks (id) ON DELETE SET NULL,
  conflict_type TEXT NOT NULL CHECK (conflict_type IN ('schedule_overlap', 'expired_document', 'equipment_mismatch', 'over_assignment')),
  details JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  resolved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX dispatch_conflicts_organization_status_idx
  ON dispatch_conflicts (organization_id, status, detected_at DESC);
CREATE INDEX dispatch_conflicts_load_id_idx ON dispatch_conflicts (load_id);

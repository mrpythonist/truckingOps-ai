-- v1.0.1 First Paid Pilot (Phase 10).
--
-- Pilot measurements: baseline and actual figures for a pilot
-- customer, recorded by a Platform Admin. A baseline is recorded
-- BEFORE the pilot starts (loads per month, invoice cycle days, DSO,
-- rejection rate, supervision minutes per load, same-day invoicing
-- share); actuals are recorded during and after. `source` names
-- where the number came from ('customer_statement' or 'measured'):
-- a figure with no source is not a measurement. `time_saved` is
-- recorded only when both a baseline and an actual supervision
-- figure exist — it is never estimated. No rows are seeded: a
-- measurement exists only because it was recorded from a real pilot.

CREATE TABLE pilot_measurements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  metric_key TEXT NOT NULL,
  value NUMERIC NOT NULL,
  unit TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('baseline', 'actual')),
  source TEXT NOT NULL CHECK (source IN ('customer_statement', 'measured')),
  recorded_by UUID REFERENCES users (id) ON DELETE SET NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX pilot_measurements_organization_id_idx ON pilot_measurements (organization_id);
CREATE INDEX pilot_measurements_metric_idx ON pilot_measurements (organization_id, metric_key, kind);

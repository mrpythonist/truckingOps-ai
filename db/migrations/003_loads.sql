-- 003_loads.sql
-- Loads, load stops, rate confirmations.
-- A revised rate confirmation never overwrites the old row: the old row
-- keeps is_current = FALSE and a new row is created with version + 1.

CREATE TABLE loads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  broker_id UUID REFERENCES brokers (id) ON DELETE SET NULL,
  customer_id UUID REFERENCES customers (id) ON DELETE SET NULL,
  driver_id UUID REFERENCES drivers (id) ON DELETE SET NULL,
  truck_id UUID REFERENCES trucks (id) ON DELETE SET NULL,
  trailer_id UUID REFERENCES trailers (id) ON DELETE SET NULL,
  load_number TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'dispatched', 'picked_up', 'in_transit', 'delivered', 'invoiced', 'paid', 'cancelled', 'exception')),
  equipment_type TEXT,
  commodity TEXT,
  weight_lbs INT,
  pieces INT,
  pickup_date TIMESTAMPTZ,
  delivery_date TIMESTAMPTZ,
  line_haul_cents INT,
  fuel_surcharge_cents INT,
  accessorial_cents INT,
  total_rate_cents INT,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  payment_terms_days INT,
  source_message_id TEXT,
  idempotency_key TEXT NOT NULL,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  approved_by UUID REFERENCES users (id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX loads_idempotency_key_unique ON loads (idempotency_key);
CREATE INDEX loads_organization_id_idx ON loads (organization_id);
CREATE INDEX loads_status_idx ON loads (status);
CREATE INDEX loads_broker_id_idx ON loads (broker_id);
CREATE INDEX loads_driver_id_idx ON loads (driver_id);
CREATE INDEX loads_pickup_date_idx ON loads (pickup_date);
CREATE INDEX loads_delivery_date_idx ON loads (delivery_date);
CREATE INDEX loads_load_number_idx ON loads (load_number);

CREATE TABLE load_stops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID NOT NULL REFERENCES loads (id) ON DELETE CASCADE,
  stop_type TEXT NOT NULL CHECK (stop_type IN ('pickup', 'delivery')),
  sequence INT NOT NULL,
  name TEXT,
  address JSONB NOT NULL,
  appointment_at TIMESTAMPTZ,
  arrived_at TIMESTAMPTZ,
  departed_at TIMESTAMPTZ,
  reference_numbers JSONB,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX load_stops_load_sequence_unique ON load_stops (load_id, stop_type, sequence);
CREATE INDEX load_stops_load_id_idx ON load_stops (load_id);

CREATE TABLE rate_confirmations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID NOT NULL REFERENCES loads (id) ON DELETE CASCADE,
  document_id UUID,
  broker_id UUID REFERENCES brokers (id) ON DELETE SET NULL,
  rate_con_number TEXT,
  line_haul_cents INT NOT NULL,
  fuel_surcharge_cents INT NOT NULL DEFAULT 0,
  accessorial_cents INT NOT NULL DEFAULT 0,
  total_rate_cents INT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  payment_terms_days INT,
  billing_email TEXT,
  billing_instructions TEXT,
  version INT NOT NULL DEFAULT 1,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  extracted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX rate_confirmations_load_id_idx ON rate_confirmations (load_id);
CREATE INDEX rate_confirmations_is_current_idx ON rate_confirmations (is_current);

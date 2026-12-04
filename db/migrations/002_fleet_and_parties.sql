-- 002_fleet_and_parties.sql
-- Fleets, trucks, trailers, drivers, brokers, customers.

CREATE TABLE fleets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX fleets_organization_id_idx ON fleets (organization_id);

CREATE TABLE trucks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  fleet_id UUID REFERENCES fleets (id) ON DELETE SET NULL,
  unit_number TEXT NOT NULL,
  vin TEXT,
  make TEXT,
  model TEXT,
  year INT,
  license_plate TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'maintenance', 'out_of_service', 'retired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX trucks_org_unit_unique ON trucks (organization_id, unit_number) WHERE deleted_at IS NULL;
CREATE INDEX trucks_organization_id_idx ON trucks (organization_id);
CREATE INDEX trucks_status_idx ON trucks (status);

CREATE TABLE trailers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  fleet_id UUID REFERENCES fleets (id) ON DELETE SET NULL,
  unit_number TEXT NOT NULL,
  trailer_type TEXT CHECK (trailer_type IN ('dry van', 'reefer', 'flatbed', 'step deck', 'other')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'maintenance', 'out_of_service', 'retired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX trailers_org_unit_unique ON trailers (organization_id, unit_number) WHERE deleted_at IS NULL;
CREATE INDEX trailers_organization_id_idx ON trailers (organization_id);

CREATE TABLE drivers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  cdl_number TEXT,
  cdl_state CHAR(2),
  cdl_expiry DATE,
  medical_cert_expiry DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'on_leave')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX drivers_organization_id_idx ON drivers (organization_id);
CREATE INDEX drivers_medical_cert_expiry_idx ON drivers (medical_cert_expiry);
CREATE INDEX drivers_cdl_expiry_idx ON drivers (cdl_expiry);

CREATE TABLE brokers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  mc_number TEXT,
  email TEXT,
  phone TEXT,
  billing_email TEXT,
  payment_terms_days INT DEFAULT 30,
  quick_pay_terms TEXT,
  factoring_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX brokers_organization_id_idx ON brokers (organization_id);
CREATE INDEX brokers_mc_number_idx ON brokers (mc_number);

CREATE TABLE customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  contact_name TEXT,
  email TEXT,
  phone TEXT,
  billing_email TEXT,
  payment_terms_days INT DEFAULT 30,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX customers_organization_id_idx ON customers (organization_id);

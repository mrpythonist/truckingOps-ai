-- 037_compliance_monitoring.sql
-- Compliance Monitoring Agent (v0.8.1): driver document tracking, CDL
-- and medical certification reminders, vehicle document monitoring,
-- inspection records, driver qualification file completeness checks,
-- compliance task reminders, audit document preparation, human
-- escalation.
--
-- FLAG ONLY, NEVER CERTIFY. Evaluation produces flags (expired,
-- expiring soon, missing) with a source, a timestamp, a rule, and a
-- named human owner. It never produces a compliance verdict: no row
-- here says a driver is "compliant", "qualified", or "cleared for
-- dispatch", and no flag ever changes a driver, truck, or load status.
-- A flag creates a compliance task for a human to act on; the task is
-- the traceable artifact, and the evaluation run itself is recorded
-- with its flag summary. Audit preparation assembles the documents,
-- tasks, and open exceptions into one pack for a human auditor — the
-- pack is a preparation aid, not a certification.
--
-- Required documents, by subject (a "missing" flag means the row or
-- the field is absent — the platform reports the absence, it does not
-- assume the document exists):
--   driver: CDL (drivers.cdl_number + cdl_expiry) and medical
--     certificate (drivers.medical_cert_expiry). A drug-test document
--     row (kind 'drug_test') is tracked when present, not required.
--   truck: registration, insurance, annual inspection — tracked only
--     through compliance_documents rows; the platform cannot know
--     about a document nobody recorded, so an absent row is a
--     "missing" flag, never a pass.
--   trailer: annual inspection — same rule as trucks.

CREATE TABLE compliance_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  driver_id UUID REFERENCES drivers (id) ON DELETE CASCADE,
  truck_id UUID REFERENCES trucks (id) ON DELETE CASCADE,
  trailer_id UUID REFERENCES trailers (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('cdl', 'medical_certificate', 'drug_test',
    'vehicle_registration', 'vehicle_insurance', 'annual_inspection', 'other')),
  document_number TEXT,
  issued_date DATE,
  expiry_date DATE,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'upload')),
  document_id UUID REFERENCES documents (id) ON DELETE SET NULL,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT compliance_documents_one_subject_check
    CHECK (num_nonnulls(driver_id, truck_id, trailer_id) = 1)
);
CREATE INDEX compliance_documents_org_driver_idx ON compliance_documents (organization_id, driver_id);
CREATE INDEX compliance_documents_org_truck_idx ON compliance_documents (organization_id, truck_id);
CREATE INDEX compliance_documents_org_expiry_idx ON compliance_documents (organization_id, expiry_date);

CREATE TABLE compliance_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  driver_id UUID REFERENCES drivers (id) ON DELETE SET NULL,
  truck_id UUID REFERENCES trucks (id) ON DELETE SET NULL,
  trailer_id UUID REFERENCES trailers (id) ON DELETE SET NULL,
  compliance_document_id UUID REFERENCES compliance_documents (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('cdl_renewal', 'medical_renewal', 'drug_test',
    'registration_renewal', 'insurance_renewal', 'inspection_due', 'dqf_review',
    'audit_preparation')),
  title TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  owner_id UUID REFERENCES users (id) ON DELETE SET NULL,
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_progress', 'done', 'dismissed')),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('evaluation', 'manual')),
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX compliance_tasks_org_status_idx ON compliance_tasks (organization_id, status);
CREATE INDEX compliance_tasks_org_owner_idx ON compliance_tasks (organization_id, owner_id);
CREATE INDEX compliance_tasks_due_idx ON compliance_tasks (organization_id, due_date)
  WHERE status IN ('open', 'in_progress');
-- One open task per subject and kind: re-running an evaluation never
-- duplicates a task that is already open for the same flag.
CREATE UNIQUE INDEX compliance_tasks_one_open_per_subject_kind_unique
  ON compliance_tasks (organization_id, COALESCE(driver_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(truck_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(trailer_id, '00000000-0000-0000-0000-000000000000'::uuid), kind)
  WHERE status IN ('open', 'in_progress');

CREATE TABLE compliance_evaluations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  evaluated_by UUID REFERENCES users (id) ON DELETE SET NULL,
  drivers_checked INT NOT NULL DEFAULT 0,
  trucks_checked INT NOT NULL DEFAULT 0,
  trailers_checked INT NOT NULL DEFAULT 0,
  flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  tasks_created INT NOT NULL DEFAULT 0,
  tasks_existing INT NOT NULL DEFAULT 0,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX compliance_evaluations_org_idx ON compliance_evaluations (organization_id, evaluated_at DESC);

-- No new exception type: escalations use the existing 'compliance_flag'.
-- No approvals subject: compliance work is flag-and-task, not approval.

INSERT INTO permissions (key, description) VALUES
  ('compliance:manage', 'Record compliance documents, run evaluations, manage tasks and escalate flags')
ON CONFLICT (key) DO NOTHING;
-- Note: compliance:view predates this version (seeded by migration 001
-- for Owner, Dispatcher, and Safety).

-- Owner: compliance:manage (view predates from migration 001).
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key = 'compliance:manage'
ON CONFLICT DO NOTHING;

-- Safety: compliance:manage (the compliance role; view predates).
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000004', id FROM permissions
WHERE key = 'compliance:manage'
ON CONFLICT DO NOTHING;

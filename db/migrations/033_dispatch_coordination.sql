-- 033_dispatch_coordination.sql
-- Dispatch Coordination Agent (v0.7.2): driver/truck availability,
-- equipment compatibility, schedule conflicts, assignment
-- recommendations, approval-based dispatch, assignment history.
--
-- A dispatch_assignment is a recommendation until a human approves it
-- in the Approval Center (subject_type 'dispatch_assignment'). NO
-- dispatch executes without that approval: the load's driver/truck
-- and its move to 'dispatched' happen only in the approval execution
-- (see services/dispatchService.ts executeDispatch). The score is a
-- deterministic ranking aid, never a decision.

CREATE TABLE dispatch_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  load_id UUID NOT NULL REFERENCES loads (id) ON DELETE CASCADE,
  driver_id UUID REFERENCES drivers (id) ON DELETE SET NULL,
  truck_id UUID REFERENCES trucks (id) ON DELETE SET NULL,
  trailer_id UUID REFERENCES trailers (id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'recommended'
    CHECK (status IN ('recommended', 'pending_approval', 'approved', 'rejected',
                      'dispatched', 'completed', 'cancelled')),
  recommended_by TEXT NOT NULL DEFAULT 'user'
    CHECK (recommended_by IN ('dispatch_agent', 'user')),
  score INT NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  instructions TEXT,
  approval_id UUID REFERENCES approvals (id) ON DELETE SET NULL,
  requested_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decided_by UUID REFERENCES users (id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX dispatch_assignments_org_load_idx ON dispatch_assignments (organization_id, load_id);
CREATE INDEX dispatch_assignments_driver_idx ON dispatch_assignments (organization_id, driver_id);
CREATE INDEX dispatch_assignments_truck_idx ON dispatch_assignments (organization_id, truck_id);
-- One live assignment per load: a load is dispatched once.
CREATE UNIQUE INDEX dispatch_assignments_live_unique
  ON dispatch_assignments (organization_id, load_id)
  WHERE status IN ('recommended', 'pending_approval', 'approved', 'dispatched');

-- Append-only assignment history (who did what, when).
CREATE TABLE dispatch_assignment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  assignment_id UUID NOT NULL REFERENCES dispatch_assignments (id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL DEFAULT 'user',
  actor_id TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX dispatch_assignment_events_assignment_idx ON dispatch_assignment_events (assignment_id);

-- The approvals CHECK constraint predates dispatch assignments: extend
-- it so a dispatch_assignment approval row can be created.
ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_subject_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_subject_type_check
  CHECK (subject_type IN ('load_draft', 'invoice_draft', 'outbound_email',
    'broker_communication', 'invoice_submission', 'load_change',
    'dispatch_assignment'));

INSERT INTO permissions (key, description) VALUES
  ('dispatch:view', 'View dispatch recommendations, assignments and history'),
  ('dispatch:manage', 'Create dispatch recommendations and request dispatch approval')
ON CONFLICT (key) DO NOTHING;

-- Owner: both dispatch keys.
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000001', id FROM permissions
WHERE key IN ('dispatch:view', 'dispatch:manage')
ON CONFLICT DO NOTHING;

-- Dispatcher: both dispatch keys (runs loads and drivers).
INSERT INTO role_permissions (role_id, permission_id)
SELECT '00000000-0000-0000-0000-000000000002', id FROM permissions
WHERE key IN ('dispatch:view', 'dispatch:manage')
ON CONFLICT DO NOTHING;

-- 016_notification_preferences.sql
-- Per-user notification preferences (v0.3.5) and the activity:view
-- permission. `types` holds per-type channel overrides, e.g.
-- {"approval_escalated": {"email": false}}; an absent type means both
-- channels on (subject to the two top-level toggles). No row means the
-- defaults (email on, in-app on, no overrides).

CREATE TABLE notification_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  in_app_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  types JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT notification_preferences_user_org_unique UNIQUE (user_id, organization_id)
);
CREATE INDEX notification_preferences_user_id_idx ON notification_preferences (user_id);

INSERT INTO permissions (key, description)
VALUES ('activity:view', 'View the unified activity feed')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE p.key = 'activity:view'
  AND r.organization_id IS NULL
  AND r.name IN ('Owner', 'Dispatcher', 'Office/AR Clerk', 'Safety')
ON CONFLICT DO NOTHING;

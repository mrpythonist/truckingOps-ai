-- Migration 042 down: drop the service-management tables and the two
-- service permissions. Configurations, assignments, and SLA history
-- are lost with it.

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('service:view', 'service:manage')
);
DELETE FROM permissions WHERE key IN ('service:view', 'service:manage');
ALTER TABLE support_tickets DROP COLUMN IF EXISTS category;
DROP TABLE IF EXISTS sla_events;
DROP TABLE IF EXISTS supervision_assignments;
DROP TABLE IF EXISTS service_configs;

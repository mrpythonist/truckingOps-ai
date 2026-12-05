-- 031_tracking_framework.down.sql

DROP TABLE IF EXISTS tracking_events;
DROP TABLE IF EXISTS tracking_positions;
DROP TABLE IF EXISTS tracking_sync_runs;
DROP TABLE IF EXISTS tracking_connections;

DELETE FROM role_permissions WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('tracking:view', 'tracking:manage')
);
DELETE FROM permissions WHERE key IN ('tracking:view', 'tracking:manage');

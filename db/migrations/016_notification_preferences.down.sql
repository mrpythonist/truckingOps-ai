-- 016_notification_preferences.down.sql
DELETE FROM role_permissions
WHERE permission_id = (SELECT id FROM permissions WHERE key = 'activity:view');
DELETE FROM permissions WHERE key = 'activity:view';
DROP TABLE notification_preferences;

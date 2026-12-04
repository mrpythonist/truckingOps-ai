DROP TABLE email_sync_runs;
DROP TABLE email_attachments;
DROP TABLE email_messages;
DELETE FROM role_permissions WHERE permission_id IN (
  SELECT id FROM permissions WHERE key = 'integrations:view'
);
DELETE FROM permissions WHERE key = 'integrations:view';

-- Migration 041 down: drop the onboarding tables and the two
-- onboarding permissions. Invitations and checklist progress are
-- lost with it; organisations keep their onboarding_status value.

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('onboarding:view', 'onboarding:manage')
);
DELETE FROM permissions WHERE key IN ('onboarding:view', 'onboarding:manage');
DROP TABLE IF EXISTS user_invitations;
DROP TABLE IF EXISTS onboarding_checklist_items;
DROP TABLE IF EXISTS onboarding_checklists;

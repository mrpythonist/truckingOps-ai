-- Down migration for 058_enterprise_readiness.sql (v1.7.0).
DROP TABLE IF EXISTS compliance_assessments;
DROP TABLE IF EXISTS enterprise_onboarding_plans;
DROP TABLE IF EXISTS custom_integrations;
DROP TABLE IF EXISTS enterprise_settings;

DELETE FROM role_permissions
WHERE role_id = '00000000-0000-0000-0000-000000000001'
  AND permission_id IN (SELECT id FROM permissions WHERE key IN ('enterprise:view', 'enterprise:manage'));
DELETE FROM permissions WHERE key IN ('enterprise:view', 'enterprise:manage');

-- Migration 044 down: drop the usage/cost tables and the two usage
-- permissions. Cost rates, limits, and alert rules are lost with it.
-- usage_records rows (migration 009) are untouched.

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE key IN ('usage:view', 'usage:manage')
);
DELETE FROM permissions WHERE key IN ('usage:view', 'usage:manage');
DROP TABLE IF EXISTS cost_alerts;
DROP TABLE IF EXISTS usage_limits;
DROP TABLE IF EXISTS cost_rates;

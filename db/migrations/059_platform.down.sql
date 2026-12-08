-- Down migration for 059_platform.sql (v2.0.0).
DROP TABLE IF EXISTS usage_price_tiers;
DROP TABLE IF EXISTS orchestration_runs;
DROP TABLE IF EXISTS orchestrations;
DROP TABLE IF EXISTS tenant_quotas;
DROP TABLE IF EXISTS organization_products;
DROP TABLE IF EXISTS products;

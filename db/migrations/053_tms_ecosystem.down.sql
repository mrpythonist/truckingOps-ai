-- Down migration for 053_tms_ecosystem.sql (v1.2.0).
DROP TABLE IF EXISTS integration_onboarding_steps;
DROP TABLE IF EXISTS integration_sync_runs;
DROP TABLE IF EXISTS integration_adapters;

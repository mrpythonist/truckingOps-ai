-- Down migration for 057_managed_operations.sql (v1.6.0).
DROP TABLE IF EXISTS onboarding_targets;
DROP TABLE IF EXISTS cost_budgets;
DROP TABLE IF EXISTS health_monitors;
DROP TABLE IF EXISTS workload_routes;
DROP TABLE IF EXISTS supervision_queues;

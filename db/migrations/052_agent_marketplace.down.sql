-- Down migration for 052_agent_marketplace.sql (v1.1.0).
DROP TABLE IF EXISTS agent_deployments;
DROP TABLE IF EXISTS agent_template_versions;
DROP TABLE IF EXISTS agent_templates;

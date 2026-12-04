-- 007_agents_and_workflows.down.sql
ALTER TABLE document_extractions DROP CONSTRAINT IF EXISTS document_extractions_agent_execution_id_fk;
DROP TABLE IF EXISTS agent_executions;
DROP TABLE IF EXISTS workflow_executions;
DROP TABLE IF EXISTS workflows;
DROP TABLE IF EXISTS agent_versions;
DROP TABLE IF EXISTS agents;

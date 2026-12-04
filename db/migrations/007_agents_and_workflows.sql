-- 007_agents_and_workflows.sql
-- Agent catalog (seeded), agent versions, agent executions, workflows,
-- workflow executions. The FK from document_extractions to
-- agent_executions is added here, after agent_executions exists.

CREATE TABLE agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  default_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE agent_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  graph_definition JSONB,
  model TEXT,
  prompt_version TEXT,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  released_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX agent_versions_agent_version_unique ON agent_versions (agent_id, version);

CREATE TABLE workflows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  definition JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workflow_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  workflow_id UUID NOT NULL REFERENCES workflows (id) ON DELETE RESTRICT,
  load_id UUID REFERENCES loads (id) ON DELETE SET NULL,
  invoice_id UUID REFERENCES invoices (id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'awaiting_approval', 'completed', 'failed', 'cancelled', 'exception')),
  current_state TEXT,
  idempotency_key TEXT,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX workflow_executions_idempotency_unique ON workflow_executions (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX workflow_executions_organization_id_idx ON workflow_executions (organization_id);
CREATE INDEX workflow_executions_status_idx ON workflow_executions (status);
CREATE INDEX workflow_executions_load_id_idx ON workflow_executions (load_id);

CREATE TABLE agent_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  agent_id UUID NOT NULL REFERENCES agents (id) ON DELETE RESTRICT,
  agent_version_id UUID REFERENCES agent_versions (id) ON DELETE SET NULL,
  workflow_execution_id UUID REFERENCES workflow_executions (id) ON DELETE SET NULL,
  load_id UUID REFERENCES loads (id) ON DELETE SET NULL,
  thread_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'awaiting_approval', 'completed', 'failed', 'cancelled', 'timed_out')),
  input JSONB,
  output JSONB,
  steps_used INT,
  tokens_in INT,
  tokens_out INT,
  estimated_cost_cents INT,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX agent_executions_organization_id_idx ON agent_executions (organization_id);
CREATE INDEX agent_executions_agent_id_idx ON agent_executions (agent_id);
CREATE INDEX agent_executions_load_id_idx ON agent_executions (load_id);
CREATE INDEX agent_executions_thread_id_idx ON agent_executions (thread_id);
CREATE INDEX agent_executions_status_idx ON agent_executions (status);
CREATE INDEX agent_executions_started_at_idx ON agent_executions (started_at);

ALTER TABLE document_extractions
  ADD CONSTRAINT document_extractions_agent_execution_id_fk
  FOREIGN KEY (agent_execution_id) REFERENCES agent_executions (id) ON DELETE SET NULL;

-- Seed: the eight agents from AGENT_SPECIFICATIONS.md (no versions yet;
-- versions are released by the agent service in Phase 2+).
INSERT INTO agents (key, name, description) VALUES
  ('load_intake', 'Load Intake', 'Reads broker email, extracts rate confirmations, drafts loads.'),
  ('document_management', 'Document Management', 'Classifies, extracts and matches BOL, POD and other documents.'),
  ('load_tracking', 'Load Tracking', 'Polls telematics and processes tracking webhooks.'),
  ('broker_communication', 'Broker Communication', 'Drafts broker messages and follow-ups for approval.'),
  ('invoice_automation', 'Invoice Automation', 'Prepares invoice drafts from approved rate confirmations.'),
  ('payment_follow_up', 'Payment Follow-Up', 'Monitors due and overdue invoices and drafts reminders.'),
  ('compliance_monitoring', 'Compliance Monitoring', 'Flags driver qualification and hours issues; never certifies.'),
  ('operations_intelligence', 'Operations Intelligence', 'Summarizes operations and usage for the organization.');

-- Seed: workflow definitions (load intake first; the rest are placeholders
-- whose definitions are completed when their agent ships).
INSERT INTO workflows (key, name, description) VALUES
  ('load_intake', 'Load Intake', 'Email to approved load draft.'),
  ('document_processing', 'Document Processing', 'Document upload to matched, validated extraction.'),
  ('invoice_preparation', 'Invoice Preparation', 'Approved load to approved invoice draft.'),
  ('payment_follow_up', 'Payment Follow-Up', 'Due invoice to paid, with approved reminders.'),
  ('load_tracking', 'Load Tracking', 'Tracking updates for active loads.'),
  ('broker_communication', 'Broker Communication', 'Approved broker messages.'),
  ('compliance_monitoring', 'Compliance Monitoring', 'Compliance flagging for review.');

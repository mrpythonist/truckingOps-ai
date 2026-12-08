-- v1.1.0 Advanced Agent Marketplace (Phase 11).
--
-- Reusable agent templates with versioned releases and per-organization
-- deployments. A template wraps one catalog agent (agents table,
-- migration 007) with a default configuration. Versions are explicit
-- releases: only a 'released' version can be deployed to an
-- organization, and a deployment pins exactly one version, so a
-- template upgrade is a deliberate, auditable act — never a silent
-- change to a customer's running agent. Performance comparison reads
-- real agent_executions rows for the deployed agent + organization;
-- a template with no runs reports zeros and nulls, never invented
-- figures.

CREATE TABLE agent_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id UUID NOT NULL REFERENCES agents (id) ON DELETE RESTRICT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  default_config JSONB NOT NULL DEFAULT '{}',
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX agent_templates_agent_id_idx ON agent_templates (agent_id);

CREATE TABLE agent_template_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id UUID NOT NULL REFERENCES agent_templates (id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  config JSONB NOT NULL DEFAULT '{}',
  changelog TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'released', 'deprecated')),
  released_at TIMESTAMPTZ,
  created_by UUID REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX agent_template_versions_template_version_unique
  ON agent_template_versions (template_id, version);
CREATE INDEX agent_template_versions_template_id_idx
  ON agent_template_versions (template_id);

CREATE TABLE agent_deployments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  template_id UUID NOT NULL REFERENCES agent_templates (id) ON DELETE RESTRICT,
  template_version_id UUID NOT NULL REFERENCES agent_template_versions (id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  config_override JSONB NOT NULL DEFAULT '{}',
  deployed_by UUID REFERENCES users (id) ON DELETE SET NULL,
  deployed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX agent_deployments_org_template_unique
  ON agent_deployments (organization_id, template_id);
CREATE INDEX agent_deployments_organization_id_idx
  ON agent_deployments (organization_id);
CREATE INDEX agent_deployments_template_id_idx
  ON agent_deployments (template_id);

-- Seed: one standard template per catalog agent, with a released v1.0.0.
-- The template mirrors the agent as shipped; no behavior is invented.
INSERT INTO agent_templates (agent_id, key, name, description)
SELECT id, key,
  CASE key
    WHEN 'load_intake' THEN 'Load Intake — Standard'
    WHEN 'document_management' THEN 'Document Management — Standard'
    WHEN 'load_tracking' THEN 'Load Tracking — Standard'
    WHEN 'broker_communication' THEN 'Broker Communication — Standard'
    WHEN 'invoice_automation' THEN 'Invoice Automation — Standard'
    WHEN 'payment_follow_up' THEN 'Payment Follow-Up — Standard'
    WHEN 'compliance_monitoring' THEN 'Compliance Monitoring — Standard'
    WHEN 'operations_intelligence' THEN 'Operations Intelligence — Standard'
  END,
  description
FROM agents;

INSERT INTO agent_template_versions (template_id, version, config, changelog, status, released_at)
SELECT id, '1.0.0', default_config, 'Initial marketplace release: the agent as shipped.', 'released', now()
FROM agent_templates;

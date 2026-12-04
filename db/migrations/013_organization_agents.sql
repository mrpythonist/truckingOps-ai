-- 013_organization_agents.sql
-- Per-organization agent configuration (v0.3.2). The agent catalog itself
-- (agents table) is global and seeded by migration 007; this table holds
-- each tenant's enable/disable state, configuration, and pinned version.
-- No agent version is released yet, so pinned_version_id is NULL until
-- the agent service releases versions (Phase 2+).

CREATE TABLE organization_agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  agent_id UUID NOT NULL REFERENCES agents (id) ON DELETE RESTRICT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  config JSONB NOT NULL DEFAULT '{}',
  pinned_version_id UUID REFERENCES agent_versions (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX organization_agents_org_agent_unique
  ON organization_agents (organization_id, agent_id);
CREATE INDEX organization_agents_organization_id_idx
  ON organization_agents (organization_id);

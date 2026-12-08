import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';

/* ------------------------------------------------------------------ */
/* v1.1.0 Advanced Agent Marketplace                                   */
/* ------------------------------------------------------------------ */

/**
 * Reusable agent templates with versioned releases and per-organization
 * deployments. A template wraps one catalog agent; a version is an
 * explicit release (draft → released → deprecated); a deployment pins
 * one released version to one organization. Performance comparison is
 * computed from real agent_executions rows — a deployment with no runs
 * reports zeros and nulls, never invented figures.
 */

export interface AgentTemplateRow {
  id: string;
  agent_id: string;
  agent_key: string;
  key: string;
  name: string;
  description: string | null;
  default_config: Record<string, unknown>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  version_count?: number;
  latest_released_version?: string | null;
}

export interface AgentTemplateVersionRow {
  id: string;
  template_id: string;
  version: string;
  config: Record<string, unknown>;
  changelog: string | null;
  status: 'draft' | 'released' | 'deprecated';
  released_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AgentDeploymentRow {
  id: string;
  organization_id: string;
  template_id: string;
  template_key: string;
  template_version_id: string;
  version: string;
  status: 'active' | 'paused';
  config_override: Record<string, unknown>;
  deployed_by: string | null;
  deployed_at: string;
  created_at: string;
  updated_at: string;
}

const TEMPLATE_COLUMNS =
  't.id, t.agent_id, a.key AS agent_key, t.key, t.name, t.description, t.default_config, t.created_by, t.created_at, t.updated_at';

const VERSION_COLUMNS =
  'id, template_id, version, config, changelog, status, released_at, created_by, created_at, updated_at';

const DEPLOYMENT_COLUMNS =
  'd.id, d.organization_id, d.template_id, t.key AS template_key, d.template_version_id, v.version, d.status, d.config_override, d.deployed_by, d.deployed_at, d.created_at, d.updated_at';

const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9.\-]{0,31}$/;
const KEY_RE = /^[a-z0-9][a-z0-9\-]{0,63}$/;

export async function createTemplate(
  adminId: string,
  input: {
    agent_key: string;
    key: string;
    name: string;
    description?: string | null;
    default_config?: Record<string, unknown>;
  },
): Promise<AgentTemplateRow> {
  if (!KEY_RE.test(input.key)) {
    throw validationError('key must be lowercase letters, digits and hyphens');
  }
  if (input.name.trim().length === 0 || input.name.length > 200) {
    throw validationError('name is required and at most 200 characters');
  }
  const agent = await queryOne<{ id: string }>(`SELECT id FROM agents WHERE key = $1`, [
    input.agent_key,
  ]);
  if (!agent) throw notFound(`Agent '${input.agent_key}' not found`);
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM agent_templates WHERE key = $1`,
    [input.key],
  );
  if (existing) throw conflict(`A template with key '${input.key}' already exists`);
  const row = await queryOne<{ id: string }>(
    `INSERT INTO agent_templates (agent_id, key, name, description, default_config, created_by)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     RETURNING id`,
    [
      agent.id,
      input.key,
      input.name.trim(),
      input.description ?? null,
      JSON.stringify(input.default_config ?? {}),
      adminId,
    ],
  );
  // RETURNING cannot join agents, so fetch the full row (with agent_key).
  return (await getTemplate(row!.id)) as AgentTemplateRow;
}

export async function listTemplates(): Promise<AgentTemplateRow[]> {
  const rows = await query<AgentTemplateRow & { version_count: string }>(
    `SELECT ${TEMPLATE_COLUMNS},
            (SELECT COUNT(*) FROM agent_template_versions v WHERE v.template_id = t.id) AS version_count,
            (SELECT v.version FROM agent_template_versions v
              WHERE v.template_id = t.id AND v.status = 'released'
              ORDER BY v.released_at DESC NULLS LAST, v.created_at DESC LIMIT 1) AS latest_released_version
     FROM agent_templates t JOIN agents a ON a.id = t.agent_id
     ORDER BY t.key`,
  );
  return rows.map((r) => ({ ...r, version_count: Number(r.version_count) }));
}

export async function getTemplate(id: string): Promise<AgentTemplateRow | null> {
  const row = await queryOne<AgentTemplateRow>(
    `SELECT ${TEMPLATE_COLUMNS} FROM agent_templates t JOIN agents a ON a.id = t.agent_id WHERE t.id = $1`,
    [id],
  );
  if (!row) return null;
  const versions = await listTemplateVersions(id);
  return { ...row, version_count: versions.length };
}

export async function listTemplateVersions(
  templateId: string,
): Promise<AgentTemplateVersionRow[]> {
  return query<AgentTemplateVersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM agent_template_versions WHERE template_id = $1 ORDER BY created_at`,
    [templateId],
  );
}

export async function createVersion(
  templateId: string,
  adminId: string,
  input: { version: string; config?: Record<string, unknown>; changelog?: string | null },
): Promise<AgentTemplateVersionRow> {
  if (!VERSION_RE.test(input.version)) {
    throw validationError('version must look like 1.2.0 (letters, digits, dots, hyphens)');
  }
  const template = await queryOne<{ id: string }>(
    `SELECT id FROM agent_templates WHERE id = $1`,
    [templateId],
  );
  if (!template) throw notFound('Agent template not found');
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM agent_template_versions WHERE template_id = $1 AND version = $2`,
    [templateId, input.version],
  );
  if (existing) throw conflict(`Version '${input.version}' already exists for this template`);
  return (await queryOne<AgentTemplateVersionRow>(
    `INSERT INTO agent_template_versions (template_id, version, config, changelog, created_by)
     VALUES ($1, $2, $3::jsonb, $4, $5)
     RETURNING ${VERSION_COLUMNS}`,
    [
      templateId,
      input.version,
      JSON.stringify(input.config ?? {}),
      input.changelog ?? null,
      adminId,
    ],
  )) as AgentTemplateVersionRow;
}

export async function releaseVersion(
  templateId: string,
  versionId: string,
  adminId: string,
): Promise<AgentTemplateVersionRow> {
  const version = await queryOne<AgentTemplateVersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM agent_template_versions WHERE id = $1 AND template_id = $2`,
    [versionId, templateId],
  );
  if (!version) throw notFound('Agent template version not found');
  if (version.status !== 'draft') {
    throw conflict(`Only a draft version can be released (current status: ${version.status})`);
  }
  return (await queryOne<AgentTemplateVersionRow>(
    `UPDATE agent_template_versions
     SET status = 'released', released_at = now(), created_by = $3, updated_at = now()
     WHERE id = $1 AND template_id = $2 RETURNING ${VERSION_COLUMNS}`,
    [versionId, templateId, adminId],
  )) as AgentTemplateVersionRow;
}

export async function deprecateVersion(
  templateId: string,
  versionId: string,
  adminId: string,
): Promise<AgentTemplateVersionRow> {
  const version = await queryOne<AgentTemplateVersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM agent_template_versions WHERE id = $1 AND template_id = $2`,
    [versionId, templateId],
  );
  if (!version) throw notFound('Agent template version not found');
  if (version.status !== 'released') {
    throw conflict(`Only a released version can be deprecated (current status: ${version.status})`);
  }
  return (await queryOne<AgentTemplateVersionRow>(
    `UPDATE agent_template_versions
     SET status = 'deprecated', created_by = $3, updated_at = now()
     WHERE id = $1 AND template_id = $2 RETURNING ${VERSION_COLUMNS}`,
    [versionId, templateId, adminId],
  )) as AgentTemplateVersionRow;
}

export async function deployToOrganization(
  organizationId: string,
  adminId: string,
  input: { template_version_id: string; config_override?: Record<string, unknown> },
): Promise<AgentDeploymentRow> {
  const org = await queryOne<{ id: string }>(
    `SELECT id FROM organizations WHERE id = $1`,
    [organizationId],
  );
  if (!org) throw notFound('Organization not found');
  const version = await queryOne<{
    id: string;
    template_id: string;
    status: string;
  }>(
    `SELECT id, template_id, status FROM agent_template_versions WHERE id = $1`,
    [input.template_version_id],
  );
  if (!version) throw notFound('Agent template version not found');
  if (version.status !== 'released') {
    throw conflict(
      `Only a released version can be deployed (current status: ${version.status})`,
    );
  }
  const row = await queryOne<AgentDeploymentRow>(
    `INSERT INTO agent_deployments
       (organization_id, template_id, template_version_id, config_override, deployed_by)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (organization_id, template_id)
     DO UPDATE SET template_version_id = EXCLUDED.template_version_id,
                   config_override = EXCLUDED.config_override,
                   status = 'active',
                   deployed_by = EXCLUDED.deployed_by,
                   deployed_at = now(), updated_at = now()
     RETURNING id, organization_id, template_id, template_version_id, status,
               config_override, deployed_by, deployed_at, created_at, updated_at`,
    [
      organizationId,
      version.template_id,
      version.id,
      JSON.stringify(input.config_override ?? {}),
      adminId,
    ],
  );
  return (await getDeployment(row!.id)) as AgentDeploymentRow;
}

export async function getDeployment(id: string): Promise<AgentDeploymentRow | null> {
  return queryOne<AgentDeploymentRow>(
    `SELECT ${DEPLOYMENT_COLUMNS}
     FROM agent_deployments d
     JOIN agent_templates t ON t.id = d.template_id
     JOIN agent_template_versions v ON v.id = d.template_version_id
     WHERE d.id = $1`,
    [id],
  );
}

export async function listDeployments(
  organizationId?: string,
): Promise<AgentDeploymentRow[]> {
  if (organizationId) {
    return query<AgentDeploymentRow>(
      `SELECT ${DEPLOYMENT_COLUMNS}
       FROM agent_deployments d
       JOIN agent_templates t ON t.id = d.template_id
       JOIN agent_template_versions v ON v.id = d.template_version_id
       WHERE d.organization_id = $1 ORDER BY t.key`,
      [organizationId],
    );
  }
  return query<AgentDeploymentRow>(
    `SELECT ${DEPLOYMENT_COLUMNS}
     FROM agent_deployments d
     JOIN agent_templates t ON t.id = d.template_id
     JOIN agent_template_versions v ON v.id = d.template_version_id
     ORDER BY d.deployed_at DESC`,
  );
}

export async function setDeploymentStatus(
  deploymentId: string,
  status: 'active' | 'paused',
): Promise<AgentDeploymentRow> {
  const existing = await getDeployment(deploymentId);
  if (!existing) {
    throw notFound('Agent deployment not found');
  }
  await query(
    `UPDATE agent_deployments SET status = $2, updated_at = now() WHERE id = $1`,
    [deploymentId, status],
  );
  return (await getDeployment(deploymentId)) as AgentDeploymentRow;
}

export interface DeploymentPerformance {
  deployment_id: string;
  organization_id: string;
  template_version_id: string;
  version: string;
  status: 'active' | 'paused';
  executions: number;
  completed: number;
  failed: number;
  success_rate: number | null;
  avg_duration_seconds: number | null;
  avg_cost_cents: number | null;
}

export interface TemplatePerformance {
  template_id: string;
  template_key: string;
  agent_key: string;
  deployments: DeploymentPerformance[];
  totals: {
    executions: number;
    completed: number;
    failed: number;
    success_rate: number | null;
    avg_duration_seconds: number | null;
    avg_cost_cents: number | null;
  };
}

/**
 * Performance comparison across deployments of one template. Aggregates
 * come from agent_executions for the template's agent in each deployed
 * organization. Averages are null until a finished run with a duration
 * (or a recorded cost) exists; success rate is null until any run
 * finished (completed or failed).
 */
export async function compareTemplatePerformance(
  templateId: string,
): Promise<TemplatePerformance> {
  const template = await queryOne<{ id: string; key: string; agent_id: string; agent_key: string }>(
    `SELECT t.id, t.key, t.agent_id, a.key AS agent_key
     FROM agent_templates t JOIN agents a ON a.id = t.agent_id WHERE t.id = $1`,
    [templateId],
  );
  if (!template) throw notFound('Agent template not found');
  const deployments = await listDeployments();
  const mine = deployments.filter((d) => d.template_id === templateId);
  const rows: DeploymentPerformance[] = [];
  for (const d of mine) {
    const agg = await queryOne<{
      executions: string;
      completed: string;
      failed: string;
      avg_duration_seconds: string | null;
      avg_cost_cents: string | null;
    }>(
      `SELECT COUNT(*) AS executions,
              COUNT(*) FILTER (WHERE status = 'completed') AS completed,
              COUNT(*) FILTER (WHERE status = 'failed') AS failed,
              AVG(EXTRACT(EPOCH FROM (ended_at - started_at))) FILTER
                (WHERE status IN ('completed', 'failed') AND started_at IS NOT NULL AND ended_at IS NOT NULL)
                AS avg_duration_seconds,
              AVG(estimated_cost_cents) FILTER (WHERE estimated_cost_cents IS NOT NULL) AS avg_cost_cents
       FROM agent_executions WHERE agent_id = $1 AND organization_id = $2`,
      [template.agent_id, d.organization_id],
    );
    const executions = Number(agg!.executions);
    const completed = Number(agg!.completed);
    const failed = Number(agg!.failed);
    const finished = completed + failed;
    rows.push({
      deployment_id: d.id,
      organization_id: d.organization_id,
      template_version_id: d.template_version_id,
      version: d.version,
      status: d.status,
      executions,
      completed,
      failed,
      success_rate: finished > 0 ? completed / finished : null,
      avg_duration_seconds:
        agg!.avg_duration_seconds === null ? null : Number(agg!.avg_duration_seconds),
      avg_cost_cents: agg!.avg_cost_cents === null ? null : Number(agg!.avg_cost_cents),
    });
  }
  const totals = {
    executions: rows.reduce((n, r) => n + r.executions, 0),
    completed: rows.reduce((n, r) => n + r.completed, 0),
    failed: rows.reduce((n, r) => n + r.failed, 0),
    success_rate: null as number | null,
    avg_duration_seconds: null as number | null,
    avg_cost_cents: null as number | null,
  };
  const finished = totals.completed + totals.failed;
  totals.success_rate = finished > 0 ? totals.completed / finished : null;
  // Weighted averages across deployments, from the same raw rows.
  const all = await queryOne<{
    avg_duration_seconds: string | null;
    avg_cost_cents: string | null;
  }>(
    `SELECT
       AVG(EXTRACT(EPOCH FROM (ended_at - started_at))) FILTER
         (WHERE status IN ('completed', 'failed') AND started_at IS NOT NULL AND ended_at IS NOT NULL)
         AS avg_duration_seconds,
       AVG(estimated_cost_cents) FILTER (WHERE estimated_cost_cents IS NOT NULL) AS avg_cost_cents
     FROM agent_executions
     WHERE agent_id = $1 AND organization_id = ANY($2::uuid[])`,
    [
      template.agent_id,
      mine.map((d) => d.organization_id),
    ],
  );
  totals.avg_duration_seconds =
    all!.avg_duration_seconds === null ? null : Number(all!.avg_duration_seconds);
  totals.avg_cost_cents = all!.avg_cost_cents === null ? null : Number(all!.avg_cost_cents);
  return {
    template_id: template.id,
    template_key: template.key,
    agent_key: template.agent_key,
    deployments: rows,
    totals,
  };
}

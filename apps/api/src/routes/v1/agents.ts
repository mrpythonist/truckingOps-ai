import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { query, queryOne } from '../../db';
import { notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';

/**
 * Agent management (v0.3.2). The agent catalog (tools and approval gates)
 * is design content from AGENT_SPECIFICATIONS.md §3, served as data; the
 * per-organization state (enabled, config, pinned version) lives in
 * organization_agents (migration 013). Usage and health figures are real
 * aggregates from agent_executions: a tenant with no runs sees zeros and
 * health "no_runs", never invented numbers. No agent version is released
 * yet, so version lists are honestly empty until the agent service
 * releases versions (Phase 2+).
 */
export const agentsRouter = Router();

agentsRouter.use(requireAuth, tenantContext, idempotency);

interface AgentCatalogEntry {
  tools: string[];
  approval_gate: string;
}

export const AGENT_CATALOG: Record<string, AgentCatalogEntry> = {
  load_intake: {
    tools: [
      'read_email',
      'download_attachment',
      'extract_rate_confirmation',
      'validate_load_draft',
      'find_duplicate_loads',
      'match_broker',
      'create_load_draft',
      'request_approval',
    ],
    approval_gate:
      'A draft load requires human approval before it becomes an approved load. The agent never books, accepts, or dispatches a load on its own.',
  },
  document_management: {
    tools: [
      'classify_document',
      'extract_document',
      'match_document_to_load',
      'validate_document',
      'store_document',
      'flag_discrepancy',
    ],
    approval_gate:
      'None for extraction and matching. Discrepancies and ambiguous matches go to a human as exceptions.',
  },
  load_tracking: {
    tools: [
      'get_vehicle_location',
      'get_trip_status',
      'calculate_eta',
      'flag_delay',
      'prepare_status_update',
    ],
    approval_gate:
      'None for monitoring and flagging. Sending a status update is Agent D’s job and requires approval there.',
  },
  broker_communication: {
    tools: ['read_email', 'get_load_details', 'draft_response', 'request_approval'],
    approval_gate:
      'Every outbound communication requires human approval. Unusual requests are escalated as exceptions and never answered with a commitment.',
  },
  invoice_automation: {
    tools: [
      'get_completed_loads',
      'check_document_packet',
      'compare_rate',
      'prepare_invoice_draft',
      'request_approval',
      'submit_invoice',
    ],
    approval_gate:
      'Two gates: the invoice draft requires human approval, and submission itself is a second approval-gated step.',
  },
  payment_follow_up: {
    tools: [
      'get_overdue_invoices',
      'get_communication_history',
      'draft_follow_up',
      'request_approval',
      'generate_ar_report',
    ],
    approval_gate:
      'Every follow-up message requires human approval before sending. Disputed payments are escalated to a human and never negotiated by the agent.',
  },
  compliance_monitoring: {
    tools: [
      'get_expiring_documents',
      'get_driver_documents',
      'prepare_audit_package',
      'flag_compliance_issue',
    ],
    approval_gate:
      'Flags do not require approval to be raised; they require a human to act on them. The agent never certifies compliance or clears a driver for dispatch.',
  },
  operations_intelligence: {
    tools: ['query_loads', 'query_invoices', 'query_exceptions', 'generate_summary'],
    approval_gate: 'None — it takes no external action.',
  },
};

interface AgentRow {
  id: string;
  key: string;
  name: string;
  description: string | null;
  default_enabled: boolean;
  org_enabled: boolean | null;
  org_config: Record<string, unknown> | null;
  pinned_version_id: string | null;
  current_version: string | null;
  executions: string;
  completed: string;
  failed: string;
  tokens_total: string;
  cost_cents: string;
  last_started_at: string | null;
  last_status: string | null;
}

const AGENT_LIST_SQL = `
  SELECT a.id, a.key, a.name, a.description, a.default_enabled,
         oa.enabled AS org_enabled, oa.config AS org_config,
         oa.pinned_version_id,
         av.version AS current_version,
         COALESCE(s.executions, 0)::text AS executions,
         COALESCE(s.completed, 0)::text AS completed,
         COALESCE(s.failed, 0)::text AS failed,
         COALESCE(s.tokens_in, 0)::text AS tokens_total,
         COALESCE(s.cost_cents, 0)::text AS cost_cents,
         s.last_started_at,
         s.last_status
  FROM agents a
  LEFT JOIN organization_agents oa
    ON oa.agent_id = a.id AND oa.organization_id = $1
  LEFT JOIN agent_versions av
    ON av.agent_id = a.id AND av.is_current
  LEFT JOIN (
    SELECT agent_id,
           COUNT(*) AS executions,
           COUNT(*) FILTER (WHERE status = 'completed') AS completed,
           COUNT(*) FILTER (WHERE status = 'failed') AS failed,
           COALESCE(SUM(tokens_in), 0) + COALESCE(SUM(tokens_out), 0) AS tokens_in,
           COALESCE(SUM(estimated_cost_cents), 0) AS cost_cents,
           MAX(started_at) AS last_started_at,
           (ARRAY_AGG(status ORDER BY started_at DESC NULLS LAST, created_at DESC))[1] AS last_status
    FROM agent_executions WHERE organization_id = $1 GROUP BY agent_id
  ) s ON s.agent_id = a.id
`;

function healthOf(row: AgentRow): string {
  if (Number(row.executions) === 0) return 'no_runs';
  if (row.last_status === 'failed') return 'degraded';
  if (row.last_status === 'running') return 'running';
  return 'healthy';
}

function presentAgent(row: AgentRow): Record<string, unknown> {
  const catalog = AGENT_CATALOG[row.key] ?? { tools: [], approval_gate: '' };
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    enabled: row.org_enabled ?? row.default_enabled,
    config: row.org_config ?? {},
    pinned_version_id: row.pinned_version_id,
    current_version: row.current_version,
    tools: catalog.tools,
    approval_gate: catalog.approval_gate,
    usage: {
      executions: Number(row.executions),
      completed: Number(row.completed),
      failed: Number(row.failed),
      tokens_total: Number(row.tokens_total),
      estimated_cost_cents: Number(row.cost_cents),
      last_started_at: row.last_started_at,
    },
    health: healthOf(row),
  };
}

agentsRouter.get('/', requirePermission('agents:view'), async (req: Request, res: Response) => {
  const rows = await query<AgentRow>(`${AGENT_LIST_SQL} ORDER BY a.key`, [
    req.user!.organization_id,
  ]);
  res.status(200).json({ data: rows.map(presentAgent) });
});

agentsRouter.get('/:key', requirePermission('agents:view'), async (req: Request, res: Response) => {
  const row = await queryOne<AgentRow>(`${AGENT_LIST_SQL} WHERE a.key = $2`, [
    req.user!.organization_id,
    req.params.key,
  ]);
  if (!row) throw notFound('Agent not found');
  res.status(200).json({ agent: presentAgent(row) });
});

const configureSchema = z.object({
  enabled: z.boolean().optional(),
  config: z.record(z.unknown()).optional(),
  pinned_version_id: z.string().uuid().nullable().optional(),
});

agentsRouter.patch(
  '/:key',
  requirePermission('agents:configure'),
  validateBody(configureSchema),
  async (req: Request, res: Response) => {
    const agent = await queryOne<{ id: string; default_enabled: boolean }>(
      `SELECT id, default_enabled FROM agents WHERE key = $1`,
      [req.params.key],
    );
    if (!agent) throw notFound('Agent not found');
    const body = req.body as {
      enabled?: boolean;
      config?: Record<string, unknown>;
      pinned_version_id?: string | null;
    };
    if (body.pinned_version_id !== undefined && body.pinned_version_id !== null) {
      const version = await queryOne<{ id: string }>(
        `SELECT id FROM agent_versions WHERE id = $1 AND agent_id = $2`,
        [body.pinned_version_id, agent.id],
      );
      if (!version) throw validationError('Unknown agent version for this agent');
    }
    // Only the fields present in the body change; an absent field keeps
    // its current value (a config-only PATCH must not reset enabled).
    const sets: string[] = [];
    const insertCols: string[] = ['organization_id', 'agent_id'];
    const insertVals: unknown[] = [req.user!.organization_id, agent.id];
    if (body.enabled !== undefined) {
      insertCols.push('enabled');
      insertVals.push(body.enabled);
      sets.push(`enabled = EXCLUDED.enabled`);
    }
    if (body.config !== undefined) {
      insertCols.push('config');
      insertVals.push(JSON.stringify(body.config));
      sets.push(`config = EXCLUDED.config`);
    }
    if (body.pinned_version_id !== undefined) {
      insertCols.push('pinned_version_id');
      insertVals.push(body.pinned_version_id);
      sets.push(`pinned_version_id = EXCLUDED.pinned_version_id`);
    }
    if (sets.length > 0) {
      const placeholders = insertCols.map((_, i) => `$${i + 1}`).join(', ');
      await query(
        `INSERT INTO organization_agents (${insertCols.join(', ')})
         VALUES (${placeholders})
         ON CONFLICT (organization_id, agent_id) DO UPDATE SET
           ${sets.join(', ')}, updated_at = now()`,
        insertVals,
      );
    }
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'agent.configure',
      subject_type: 'agent',
      subject_id: agent.id,
      details: {
        agent_key: req.params.key,
        enabled: body.enabled,
        pinned_version_id: body.pinned_version_id ?? null,
      },
      ip_address: req.ip,
    });
    const updated = await queryOne<AgentRow>(`${AGENT_LIST_SQL} WHERE a.key = $2`, [
      req.user!.organization_id,
      req.params.key,
    ]);
    res.status(200).json({ agent: updated ? presentAgent(updated) : null });
  },
);

agentsRouter.get(
  '/:key/versions',
  requirePermission('agents:view'),
  async (req: Request, res: Response) => {
    const agent = await queryOne<{ id: string }>(`SELECT id FROM agents WHERE key = $1`, [
      req.params.key,
    ]);
    if (!agent) throw notFound('Agent not found');
    const rows = await query<Record<string, unknown>>(
      `SELECT id, version, model, prompt_version, is_current, released_at, created_at
       FROM agent_versions WHERE agent_id = $1 ORDER BY created_at DESC`,
      [agent.id],
    );
    res.status(200).json({ data: rows });
  },
);

agentsRouter.get(
  '/:key/executions',
  requirePermission('agents:view'),
  async (req: Request, res: Response) => {
    const agent = await queryOne<{ id: string }>(`SELECT id FROM agents WHERE key = $1`, [
      req.params.key,
    ]);
    if (!agent) throw notFound('Agent not found');
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
    const offset = (page - 1) * perPage;
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const where = status
      ? `WHERE organization_id = $1 AND agent_id = $2 AND status = $3`
      : `WHERE organization_id = $1 AND agent_id = $2`;
    const params: unknown[] = status
      ? [req.user!.organization_id, agent.id, status]
      : [req.user!.organization_id, agent.id];
    const rows = await query<Record<string, unknown>>(
      `SELECT id, agent_id, workflow_execution_id, load_id, thread_id, status,
              steps_used, tokens_in, tokens_out, estimated_cost_cents,
              started_at, ended_at, error, created_at
       FROM agent_executions ${where}
       ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, perPage, offset],
    );
    const totalRow = await query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM agent_executions ${where}`,
      params,
    );
    const total = Number(totalRow[0]?.count ?? 0);
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) },
    });
  },
);

/**
 * Single agent execution detail. Mounted at /v1/agent-executions (see
 * API_DOCUMENTATION.md §10) as its own router: inside agentsRouter the
 * path /executions/:id would be shadowed by /:key.
 */
export const agentExecutionsRouter = Router();

agentExecutionsRouter.use(requireAuth, tenantContext, idempotency);

agentExecutionsRouter.get(
  '/:id',
  requirePermission('agents:view'),
  async (req: Request, res: Response) => {
    const row = await queryOne<Record<string, unknown>>(
      `SELECT e.*, a.key AS agent_key
       FROM agent_executions e JOIN agents a ON a.id = e.agent_id
       WHERE e.id = $1 AND e.organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!row) throw notFound('Agent execution not found');
    res.status(200).json({ execution: row });
  },
);

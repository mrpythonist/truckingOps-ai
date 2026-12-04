import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { query, queryOne } from '../../db';
import { conflict, notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import { enqueueJob } from '../../services/queue';

/**
 * Workflow management (v0.3.3): definitions, execution records, status
 * tracking, schedules, retry, cancellation, and exception handling.
 * Everything reads real rows: no execution exists until an agent (Phase 3)
 * or a retry creates one. A retry creates a new execution in status
 * 'running' and enqueues a dispatch job; with no agent runtime registered
 * the worker marks it 'failed' with a truthful error (see
 * services/workflowService.ts). Schedules are stored and validated; their
 * timed execution is deferred to the Phase 3 runtime and next_run_at
 * stays NULL until the scheduler runs.
 */
export const workflowsRouter = Router();

workflowsRouter.use(requireAuth, tenantContext, idempotency);

const CRON_RE = /^[\d*,/-]+(\s+[\d*,/-]+){4}$/;

function pagination(req: Request): { page: number; perPage: number; offset: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

async function auditAction(
  req: Request,
  action: string,
  subjectType: string,
  subjectId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await audit({
    organization_id: req.user!.organization_id,
    user_id: req.user!.id,
    actor_type: 'user',
    actor_id: req.user!.id,
    action,
    subject_type: subjectType,
    subject_id: subjectId,
    details,
    ip_address: req.ip,
  });
}

// --- Workflow definitions (seeded, read-only) ---

workflowsRouter.get(
  '/workflows',
  requirePermission('workflows:view'),
  async (req: Request, res: Response) => {
    const rows = await query<Record<string, unknown>>(
      `SELECT w.id, w.key, w.name, w.description,
            (SELECT COUNT(*)::text FROM workflow_executions e WHERE e.workflow_id = w.id AND e.organization_id = $1) AS executions
     FROM workflows w ORDER BY w.key`,
      [req.user!.organization_id],
    );
    res.status(200).json({ data: rows });
  },
);

workflowsRouter.get(
  '/workflows/:key',
  requirePermission('workflows:view'),
  async (req: Request, res: Response) => {
    const row = await queryOne<Record<string, unknown>>(
      `SELECT w.id, w.key, w.name, w.description, w.definition,
            (SELECT COUNT(*)::text FROM workflow_executions e WHERE e.workflow_id = w.id AND e.organization_id = $1) AS executions,
            (SELECT COUNT(*)::text FROM workflow_executions e WHERE e.workflow_id = w.id AND e.organization_id = $1 AND e.status = 'failed') AS failed
     FROM workflows w WHERE w.key = $2`,
      [req.user!.organization_id, req.params.key],
    );
    if (!row) throw notFound('Workflow not found');
    res.status(200).json({ workflow: row });
  },
);

// --- Workflow executions ---

const EXECUTION_COLUMNS = `id, organization_id, workflow_id, load_id, invoice_id, status,
  current_state, idempotency_key, started_at, ended_at, error, created_at, updated_at`;

workflowsRouter.get(
  '/workflow-executions',
  requirePermission('workflows:view'),
  async (req: Request, res: Response) => {
    const { page, perPage, offset } = pagination(req);
    const clauses: string[] = ['organization_id = $1'];
    const params: unknown[] = [req.user!.organization_id];
    const addFilter = (column: string, value: string | undefined): void => {
      if (value === undefined) return;
      params.push(value);
      clauses.push(`${column} = $${params.length}`);
    };
    addFilter('status', typeof req.query.status === 'string' ? req.query.status : undefined);
    addFilter(
      'workflow_id',
      typeof req.query.workflow_id === 'string' ? req.query.workflow_id : undefined,
    );
    addFilter('load_id', typeof req.query.load_id === 'string' ? req.query.load_id : undefined);
    const where = `WHERE ${clauses.join(' AND ')}`;
    const rows = await query<Record<string, unknown>>(
      `SELECT ${EXECUTION_COLUMNS} FROM workflow_executions ${where}
     ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, perPage, offset],
    );
    const totalRow = await query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM workflow_executions ${where}`,
      params,
    );
    const total = Number(totalRow[0]?.count ?? 0);
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) },
    });
  },
);

workflowsRouter.get(
  '/workflow-executions/:id',
  requirePermission('workflows:view'),
  async (req: Request, res: Response) => {
    const row = await queryOne<Record<string, unknown>>(
      `SELECT ${EXECUTION_COLUMNS} FROM workflow_executions
     WHERE id = $1 AND organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!row) throw notFound('Workflow execution not found');
    const agentExecutions = await query<Record<string, unknown>>(
      `SELECT e.id, e.agent_id, a.key AS agent_key, e.status, e.steps_used,
            e.tokens_in, e.tokens_out, e.estimated_cost_cents, e.started_at, e.ended_at, e.error
     FROM agent_executions e JOIN agents a ON a.id = e.agent_id
     WHERE e.workflow_execution_id = $1 AND e.organization_id = $2 ORDER BY e.created_at ASC`,
      [req.params.id, req.user!.organization_id],
    );
    const approvals = await query<Record<string, unknown>>(
      `SELECT id, subject_type, subject_id, status, requested_by, decided_by, decided_at, created_at
     FROM approvals WHERE workflow_execution_id = $1 AND organization_id = $2 ORDER BY created_at ASC`,
      [req.params.id, req.user!.organization_id],
    );
    res.status(200).json({ execution: row, agent_executions: agentExecutions, approvals });
  },
);

workflowsRouter.post(
  '/workflow-executions/:id/cancel',
  requirePermission('workflows:manage'),
  async (req: Request, res: Response) => {
    const row = await queryOne<{ id: string; status: string }>(
      `SELECT id, status FROM workflow_executions WHERE id = $1 AND organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!row) throw notFound('Workflow execution not found');
    if (row.status !== 'running' && row.status !== 'awaiting_approval') {
      throw conflict(
        `Only a running or awaiting-approval execution can be cancelled (current: ${row.status})`,
      );
    }
    const updated = await queryOne<Record<string, unknown>>(
      `UPDATE workflow_executions SET status = 'cancelled', ended_at = now(), updated_at = now()
     WHERE id = $1 RETURNING ${EXECUTION_COLUMNS}`,
      [req.params.id],
    );
    await auditAction(req, 'workflow_execution.cancel', 'workflow_execution', req.params.id);
    res.status(200).json({ execution: updated });
  },
);

workflowsRouter.post(
  '/workflow-executions/:id/retry',
  requirePermission('workflows:manage'),
  async (req: Request, res: Response) => {
    const original = await queryOne<Record<string, unknown>>(
      `SELECT ${EXECUTION_COLUMNS} FROM workflow_executions
     WHERE id = $1 AND organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!original) throw notFound('Workflow execution not found');
    if (original.status !== 'failed' && original.status !== 'exception') {
      throw conflict(`Only a failed execution can be retried (current: ${original.status})`);
    }
    const workflow = await queryOne<{ key: string }>(`SELECT key FROM workflows WHERE id = $1`, [
      original.workflow_id,
    ]);
    const created = await queryOne<Record<string, unknown>>(
      `INSERT INTO workflow_executions (organization_id, workflow_id, load_id, invoice_id, status, started_at)
     VALUES ($1, $2, $3, $4, 'running', now()) RETURNING ${EXECUTION_COLUMNS}`,
      [req.user!.organization_id, original.workflow_id, original.load_id, original.invoice_id],
    );
    if (!created) throw new Error('Retry failed to create a new execution');
    await enqueueJob(
      'workflow-execution',
      {
        workflow_execution_id: created.id,
        workflow_key: workflow?.key ?? 'unknown',
        organization_id: req.user!.organization_id,
      },
      `retry-${created.id as string}`,
    );
    await auditAction(req, 'workflow_execution.retry', 'workflow_execution', created.id as string, {
      retried_from: original.id,
      workflow_key: workflow?.key ?? 'unknown',
    });
    res.status(201).json({ execution: created, retried_from: original.id });
  },
);

// --- Workflow schedules ---

const scheduleSchema = z.object({
  workflow_key: z.string().min(1).max(100),
  cron: z
    .string()
    .regex(CRON_RE, 'Expected a 5-field cron expression (minute hour day month weekday)'),
  enabled: z.boolean().optional(),
});

workflowsRouter.get(
  '/workflow-schedules',
  requirePermission('workflows:view'),
  async (req: Request, res: Response) => {
    const rows = await query<Record<string, unknown>>(
      `SELECT s.id, s.workflow_id, w.key AS workflow_key, w.name AS workflow_name,
            s.cron, s.enabled, s.next_run_at, s.last_run_at, s.created_at, s.updated_at
     FROM workflow_schedules s JOIN workflows w ON w.id = s.workflow_id
     WHERE s.organization_id = $1 ORDER BY s.created_at DESC`,
      [req.user!.organization_id],
    );
    res.status(200).json({ data: rows });
  },
);

workflowsRouter.post(
  '/workflow-schedules',
  requirePermission('workflows:manage'),
  validateBody(scheduleSchema),
  async (req: Request, res: Response) => {
    const workflow = await queryOne<{ id: string }>(`SELECT id FROM workflows WHERE key = $1`, [
      req.body.workflow_key,
    ]);
    if (!workflow) throw validationError('Unknown workflow');
    try {
      const row = await queryOne<Record<string, unknown>>(
        `INSERT INTO workflow_schedules (organization_id, workflow_id, cron, enabled)
       VALUES ($1, $2, $3, $4)
       RETURNING id, workflow_id, cron, enabled, next_run_at, last_run_at, created_at, updated_at`,
        [req.user!.organization_id, workflow.id, req.body.cron, req.body.enabled ?? true],
      );
      await auditAction(req, 'workflow_schedule.create', 'workflow_schedule', row?.id as string, {
        workflow_key: req.body.workflow_key,
        cron: req.body.cron,
      });
      res.status(201).json({ schedule: { ...row, workflow_key: req.body.workflow_key } });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw conflict('A schedule with this workflow and cron already exists');
      }
      throw err;
    }
  },
);

const scheduleUpdateSchema = z.object({
  cron: z
    .string()
    .regex(CRON_RE, 'Expected a 5-field cron expression (minute hour day month weekday)')
    .optional(),
  enabled: z.boolean().optional(),
});

workflowsRouter.patch(
  '/workflow-schedules/:id',
  requirePermission('workflows:manage'),
  validateBody(scheduleUpdateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const entries = Object.entries(body).filter(([, v]) => v !== undefined);
    const existing = await queryOne<Record<string, unknown>>(
      `SELECT s.id, s.workflow_id, w.key AS workflow_key, s.cron, s.enabled, s.next_run_at, s.last_run_at, s.created_at, s.updated_at
     FROM workflow_schedules s JOIN workflows w ON w.id = s.workflow_id
     WHERE s.id = $1 AND s.organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!existing) throw notFound('Workflow schedule not found');
    if (entries.length === 0) {
      res.status(200).json({ schedule: existing });
      return;
    }
    const sets = entries.map(([k], i) => `${k} = $${i + 1}`);
    const values = entries.map(([, v]) => v);
    values.push(req.params.id, req.user!.organization_id);
    const row = await queryOne<Record<string, unknown>>(
      `UPDATE workflow_schedules SET ${sets.join(', ')}, updated_at = now()
     WHERE id = $${values.length - 1} AND organization_id = $${values.length}
     RETURNING id, workflow_id, cron, enabled, next_run_at, last_run_at, created_at, updated_at`,
      values,
    );
    await auditAction(req, 'workflow_schedule.update', 'workflow_schedule', req.params.id, {
      changed_fields: entries.map(([k]) => k),
    });
    res.status(200).json({ schedule: { ...row, workflow_key: existing.workflow_key } });
  },
);

workflowsRouter.delete(
  '/workflow-schedules/:id',
  requirePermission('workflows:manage'),
  async (req: Request, res: Response) => {
    const row = await queryOne<{ id: string }>(
      `DELETE FROM workflow_schedules WHERE id = $1 AND organization_id = $2 RETURNING id`,
      [req.params.id, req.user!.organization_id],
    );
    if (!row) throw notFound('Workflow schedule not found');
    await auditAction(req, 'workflow_schedule.delete', 'workflow_schedule', req.params.id);
    res.status(200).json({ deleted: true, id: row.id });
  },
);

// --- Exceptions ---

workflowsRouter.get(
  '/exceptions',
  requirePermission('exceptions:view'),
  async (req: Request, res: Response) => {
    const { page, perPage, offset } = pagination(req);
    const clauses: string[] = ['organization_id = $1'];
    const params: unknown[] = [req.user!.organization_id];
    const addFilter = (column: string, value: string | undefined): void => {
      if (value === undefined) return;
      params.push(value);
      clauses.push(`${column} = $${params.length}`);
    };
    addFilter('status', typeof req.query.status === 'string' ? req.query.status : undefined);
    addFilter('type', typeof req.query.type === 'string' ? req.query.type : undefined);
    addFilter('severity', typeof req.query.severity === 'string' ? req.query.severity : undefined);
    addFilter('load_id', typeof req.query.load_id === 'string' ? req.query.load_id : undefined);
    const where = `WHERE ${clauses.join(' AND ')}`;
    const rows = await query<Record<string, unknown>>(
      `SELECT id, organization_id, load_id, invoice_id, document_id, workflow_execution_id,
            type, severity, status, title, detail, assigned_to, resolved_by, resolved_at,
            created_at, updated_at
     FROM exceptions ${where}
     ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, perPage, offset],
    );
    const totalRow = await query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM exceptions ${where}`,
      params,
    );
    const total = Number(totalRow[0]?.count ?? 0);
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) },
    });
  },
);

workflowsRouter.get(
  '/exceptions/:id',
  requirePermission('exceptions:view'),
  async (req: Request, res: Response) => {
    const row = await queryOne<Record<string, unknown>>(
      `SELECT id, organization_id, load_id, invoice_id, document_id, workflow_execution_id,
            type, severity, status, title, detail, assigned_to, resolved_by, resolved_at,
            created_at, updated_at
     FROM exceptions WHERE id = $1 AND organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!row) throw notFound('Exception not found');
    res.status(200).json({ exception: row });
  },
);

workflowsRouter.post(
  '/exceptions/:id/assign',
  requirePermission('exceptions:manage'),
  validateBody(z.object({ user_id: z.string().uuid() })),
  async (req: Request, res: Response) => {
    const target = await queryOne<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [req.body.user_id, req.user!.organization_id],
    );
    if (!target) throw validationError('Unknown user in this organization');
    const row = await queryOne<Record<string, unknown>>(
      `UPDATE exceptions SET assigned_to = $1, status = 'in_review', updated_at = now()
     WHERE id = $2 AND organization_id = $3 RETURNING id, status, assigned_to`,
      [req.body.user_id, req.params.id, req.user!.organization_id],
    );
    if (!row) throw notFound('Exception not found');
    await auditAction(req, 'exception.assign', 'exception', req.params.id, {
      assigned_to: req.body.user_id,
    });
    res.status(200).json({ exception: row });
  },
);

workflowsRouter.post(
  '/exceptions/:id/resolve',
  requirePermission('exceptions:manage'),
  validateBody(z.object({ note: z.string().min(1).max(2000) })),
  async (req: Request, res: Response) => {
    const row = await queryOne<Record<string, unknown>>(
      `UPDATE exceptions
     SET status = 'resolved', resolved_by = $1, resolved_at = now(),
         detail = COALESCE(detail, '{}'::jsonb) || $2::jsonb, updated_at = now()
     WHERE id = $3 AND organization_id = $4 AND status IN ('open', 'in_review')
     RETURNING id, status, resolved_by, resolved_at`,
      [
        req.user!.id,
        JSON.stringify({ resolution_note: req.body.note }),
        req.params.id,
        req.user!.organization_id,
      ],
    );
    if (!row) {
      const exists = await queryOne<{ id: string }>(
        `SELECT id FROM exceptions WHERE id = $1 AND organization_id = $2`,
        [req.params.id, req.user!.organization_id],
      );
      if (!exists) throw notFound('Exception not found');
      throw conflict('Only an open or in-review exception can be resolved');
    }
    await auditAction(req, 'exception.resolve', 'exception', req.params.id);
    res.status(200).json({ exception: row });
  },
);

workflowsRouter.post(
  '/exceptions/:id/dismiss',
  requirePermission('organization:manage'),
  validateBody(z.object({ reason: z.string().min(1).max(2000) })),
  async (req: Request, res: Response) => {
    const row = await queryOne<Record<string, unknown>>(
      `UPDATE exceptions
     SET status = 'dismissed', resolved_by = $1, resolved_at = now(),
         detail = COALESCE(detail, '{}'::jsonb) || $2::jsonb, updated_at = now()
     WHERE id = $3 AND organization_id = $4 AND status IN ('open', 'in_review')
     RETURNING id, status, resolved_by, resolved_at`,
      [
        req.user!.id,
        JSON.stringify({ dismiss_reason: req.body.reason }),
        req.params.id,
        req.user!.organization_id,
      ],
    );
    if (!row) {
      const exists = await queryOne<{ id: string }>(
        `SELECT id FROM exceptions WHERE id = $1 AND organization_id = $2`,
        [req.params.id, req.user!.organization_id],
      );
      if (!exists) throw notFound('Exception not found');
      throw conflict('Only an open or in-review exception can be dismissed');
    }
    await auditAction(req, 'exception.dismiss', 'exception', req.params.id);
    res.status(200).json({ exception: row });
  },
);

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { conflict, notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  AGENT_KEYS,
  SUBJECT_TYPES,
  claimAgentTask,
  createAgentTask,
  createHandoff,
  getWorkflowExecution,
  getWorkflowState,
  listAgentTasks,
  listExceptionRoutes,
  listHandoffs,
  listWorkflowExecutions,
  recoverWorkflowExecution,
  routeException,
  setAgentTaskStatus,
  setExceptionRoute,
  setHandoffStatus,
  setWorkflowState,
  type AgentTaskStatus,
  type HandoffStatus,
} from '../../services/coordinationService';

/**
 * Agent coordination routes (v0.8.4): shared workflow state with
 * optimistic concurrency, agent handoffs, deduplicated agent tasks
 * with atomic claims, exception routing, and workflow recovery.
 * Recovery never rewrites history: it creates a new execution row
 * linked to the failed one.
 */

export const coordinationRouter = Router();
coordinationRouter.use(requireAuth, tenantContext, idempotency);

const subjectType = z.enum(SUBJECT_TYPES);
const agentKey = z.enum(AGENT_KEYS);

const stateSchema = z.object({
  subject_type: subjectType,
  subject_id: z.string().uuid(),
  state_key: z.string().min(1).max(200),
  state_value: z.unknown(),
  expected_version: z.number().int().positive().optional(),
});

const handoffSchema = z.object({
  from_agent: agentKey,
  to_agent: agentKey,
  subject_type: subjectType,
  subject_id: z.string().uuid(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const taskSchema = z.object({
  agent: agentKey,
  subject_type: subjectType,
  subject_id: z.string().uuid(),
  dedupe_key: z.string().min(1).max(300),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const routeSchema = z.object({
  exception_type: z.string().min(1).max(100),
  role_id: z.string().uuid().optional(),
  user_id: z.string().uuid().optional(),
  is_default: z.boolean().optional(),
});

const handoffStatuses: HandoffStatus[] = ['pending', 'accepted', 'completed', 'failed'];
const taskStatuses: AgentTaskStatus[] = ['pending', 'claimed', 'completed', 'failed'];

// --- Shared workflow state ---

coordinationRouter.post(
  '/coordination/state',
  requirePermission('coordination:manage'),
  validateBody(stateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as {
      subject_type: string;
      subject_id: string;
      state_key: string;
      state_value: unknown;
      expected_version?: number;
    };
    const row = await setWorkflowState(
      req.user!.organization_id,
      req.user!.id,
      body.subject_type,
      body.subject_id,
      body.state_key,
      body.state_value,
      body.expected_version,
    );
    res.status(201).json({ data: row });
  },
);

coordinationRouter.get(
  '/coordination/state',
  requirePermission('coordination:view'),
  async (req: Request, res: Response) => {
    const { subject_type: st, subject_id: sid, state_key: key } = req.query;
    if (typeof st !== 'string' || typeof sid !== 'string') {
      res.status(400).json({ error: 'subject_type and subject_id are required' });
      return;
    }
    res.json({
      data: await getWorkflowState(
        req.user!.organization_id,
        st,
        sid,
        typeof key === 'string' ? key : undefined,
      ),
    });
  },
);

// --- Agent handoffs ---

coordinationRouter.post(
  '/coordination/handoffs',
  requirePermission('coordination:manage'),
  validateBody(handoffSchema),
  async (req: Request, res: Response) => {
    const body = req.body as {
      from_agent: string;
      to_agent: string;
      subject_type: string;
      subject_id: string;
      payload?: Record<string, unknown>;
    };
    const handoff = await createHandoff(
      req.user!.organization_id,
      req.user!.id,
      body.from_agent,
      body.to_agent,
      body.subject_type,
      body.subject_id,
      body.payload ?? {},
    );
    res.status(201).json({ data: handoff });
  },
);

coordinationRouter.get(
  '/coordination/handoffs',
  requirePermission('coordination:view'),
  async (req: Request, res: Response) => {
    const { status, to_agent: toAgent, from_agent: fromAgent } = req.query;
    if (status && !handoffStatuses.includes(status as HandoffStatus)) {
      res.status(400).json({ error: `unknown handoff status: ${status}` });
      return;
    }
    res.json({
      data: await listHandoffs(req.user!.organization_id, {
        status: typeof status === 'string' ? status : undefined,
        toAgent: typeof toAgent === 'string' ? toAgent : undefined,
        fromAgent: typeof fromAgent === 'string' ? fromAgent : undefined,
      }),
    });
  },
);

for (const action of ['accept', 'complete', 'fail'] as const) {
  const to: HandoffStatus =
    action === 'accept' ? 'accepted' : action === 'complete' ? 'completed' : 'failed';
  coordinationRouter.post(
    `/coordination/handoffs/:id/${action}`,
    requirePermission('coordination:manage'),
    async (req: Request, res: Response) => {
      const handoff = await setHandoffStatus(
        req.user!.organization_id,
        req.user!.id,
        req.params.id,
        to,
      );
      res.json({ data: handoff });
    },
  );
}

// --- Agent tasks (deduplicated, atomically claimed) ---

coordinationRouter.post(
  '/coordination/tasks',
  requirePermission('coordination:manage'),
  validateBody(taskSchema),
  async (req: Request, res: Response) => {
    const body = req.body as {
      agent: string;
      subject_type: string;
      subject_id: string;
      dedupe_key: string;
      payload?: Record<string, unknown>;
    };
    const { task, created } = await createAgentTask(
      req.user!.organization_id,
      req.user!.id,
      body.agent,
      body.subject_type,
      body.subject_id,
      body.dedupe_key,
      body.payload ?? {},
    );
    res.status(created ? 201 : 200).json({ data: task, created });
  },
);

coordinationRouter.get(
  '/coordination/tasks',
  requirePermission('coordination:view'),
  async (req: Request, res: Response) => {
    const { status, agent } = req.query;
    if (status && !taskStatuses.includes(status as AgentTaskStatus)) {
      res.status(400).json({ error: `unknown task status: ${status}` });
      return;
    }
    res.json({
      data: await listAgentTasks(req.user!.organization_id, {
        status: typeof status === 'string' ? status : undefined,
        agent: typeof agent === 'string' ? agent : undefined,
      }),
    });
  },
);

coordinationRouter.post(
  '/coordination/tasks/:id/claim',
  requirePermission('coordination:manage'),
  async (req: Request, res: Response) => {
    const task = await claimAgentTask(req.user!.organization_id, req.user!.id, req.params.id);
    res.json({ data: task });
  },
);

for (const action of ['complete', 'fail'] as const) {
  const to: AgentTaskStatus = action === 'complete' ? 'completed' : 'failed';
  coordinationRouter.post(
    `/coordination/tasks/:id/${action}`,
    requirePermission('coordination:manage'),
    async (req: Request, res: Response) => {
      const task = await setAgentTaskStatus(
        req.user!.organization_id,
        req.user!.id,
        req.params.id,
        to,
      );
      res.json({ data: task });
    },
  );
}

// --- Exception routes ---

coordinationRouter.post(
  '/coordination/exception-routes',
  requirePermission('coordination:manage'),
  validateBody(routeSchema),
  async (req: Request, res: Response) => {
    const body = req.body as {
      exception_type: string;
      role_id?: string;
      user_id?: string;
      is_default?: boolean;
    };
    if (!body.role_id && !body.user_id) {
      throw conflict('An exception route needs a role_id or a user_id');
    }
    const route = await setExceptionRoute(
      req.user!.organization_id,
      req.user!.id,
      body.exception_type,
      { roleId: body.role_id, userId: body.user_id },
      body.is_default ?? false,
    );
    res.status(201).json({ data: route });
  },
);

coordinationRouter.get(
  '/coordination/exception-routes',
  requirePermission('coordination:view'),
  async (req: Request, res: Response) => {
    res.json({ data: await listExceptionRoutes(req.user!.organization_id) });
  },
);

coordinationRouter.post(
  '/coordination/exceptions/:id/route',
  requirePermission('coordination:manage'),
  async (req: Request, res: Response) => {
    const { exception, route } = await routeException(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
    );
    res.json({ data: { exception, route } });
  },
);

// --- Workflow execution history and recovery ---

coordinationRouter.get(
  '/coordination/workflow-executions',
  requirePermission('coordination:view'),
  async (req: Request, res: Response) => {
    const { status } = req.query;
    res.json({
      data: await listWorkflowExecutions(req.user!.organization_id, {
        status: typeof status === 'string' ? status : undefined,
      }),
    });
  },
);

coordinationRouter.get(
  '/coordination/workflow-executions/:id',
  requirePermission('coordination:view'),
  async (req: Request, res: Response) => {
    const execution = await getWorkflowExecution(req.user!.organization_id, req.params.id);
    if (!execution) throw notFound('Workflow execution not found');
    res.json({ data: execution });
  },
);

coordinationRouter.post(
  '/coordination/workflow-executions/:id/recover',
  requirePermission('coordination:manage'),
  async (req: Request, res: Response) => {
    const recovered = await recoverWorkflowExecution(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
    );
    res.status(201).json({ data: recovered });
  },
);

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  approveCollectionMessage,
  generateCollectionTasks,
  getCollectionTaskOr404,
  listCollectionTasks,
  updateCollectionTaskStatus,
  type CollectionTaskStatus,
} from '../../services/documentCollection';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';

/**
 * Document collection tasks (v0.5.4): missing paperwork turned into
 * assigned tasks with a prepared follow-up message. Messages are drafts
 * until a human approves them; nothing is sent by the system (no mail
 * provider is wired), so the approved message is handed to the office
 * to send out of band.
 */
export const collectionRouter = Router();

collectionRouter.use(requireAuth, tenantContext);

function taskView(task: {
  id: string;
  load_id: string;
  discrepancy_id: string | null;
  document_type: string;
  assignee_type: string;
  assignee_id: string | null;
  assignee_label: string;
  status: string;
  message_draft: string;
  message_status: string;
  source: string;
  due_at: string;
  created_at: string;
  completed_at: string | null;
}): Record<string, unknown> {
  return {
    id: task.id,
    load_id: task.load_id,
    discrepancy_id: task.discrepancy_id,
    document_type: task.document_type,
    assignee_type: task.assignee_type,
    assignee_id: task.assignee_id,
    assignee_label: task.assignee_label,
    status: task.status,
    message_draft: task.message_draft,
    message_status: task.message_status,
    source: task.source,
    due_at: task.due_at,
    created_at: task.created_at,
    completed_at: task.completed_at,
  };
}

const generateSchema = z.object({ load_id: z.string().uuid() });

collectionRouter.post(
  '/generate',
  requirePermission('documents:process'),
  idempotency,
  validateBody(generateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof generateSchema>;
    const { created, existing } = await generateCollectionTasks(
      req.user!.organization_id,
      body.load_id,
      req.user!.id,
    );
    res.status(200).json({
      data: {
        created: created.map(taskView),
        existing: existing.map(taskView),
      },
    });
  },
);

collectionRouter.get(
  '/',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const rows = await listCollectionTasks(req.user!.organization_id, {
      load_id: typeof req.query.load_id === 'string' ? req.query.load_id : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      assignee_type:
        typeof req.query.assignee_type === 'string' ? req.query.assignee_type : undefined,
    });
    res.status(200).json({ data: rows.map(taskView) });
  },
);

collectionRouter.get(
  '/:id',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const task = await getCollectionTaskOr404(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: taskView(task) });
  },
);

const statusSchema = z.object({
  status: z.enum(['open', 'in_progress', 'waiting', 'completed', 'cancelled']),
});

collectionRouter.patch(
  '/:id',
  requirePermission('documents:process'),
  validateBody(statusSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof statusSchema>;
    const task = await updateCollectionTaskStatus(
      req.user!.organization_id,
      req.params.id,
      body.status as CollectionTaskStatus,
      req.user!.id,
    );
    res.status(200).json({ data: taskView(task) });
  },
);

collectionRouter.post(
  '/:id/message/approve',
  requirePermission('documents:process'),
  idempotency,
  async (req: Request, res: Response) => {
    const task = await approveCollectionMessage(
      req.user!.organization_id,
      req.params.id,
      req.user!.id,
    );
    res.status(200).json({ data: taskView(task) });
  },
);

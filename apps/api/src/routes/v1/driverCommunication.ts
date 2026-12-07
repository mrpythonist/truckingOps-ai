import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  approveTemplate,
  cancelDriverMessage,
  createDriverMessage,
  createTemplate,
  getDriverMessage,
  getPreferences,
  listDriverMessages,
  listTemplates,
  requestDriverMessageApproval,
  scheduleReminder,
  upsertPreferences,
  type MessageChannel,
  type MessageKind,
} from '../../services/driverCommunicationService';

/**
 * Driver communication routes (v0.7.4): preferences, approved message
 * templates, driver messages, reminders, history.
 *
 * Messages are drafts until a human approves them in the Approval
 * Center. Approval executes the send through the log-mode path (email
 * via the log-mode mailer; SMS/app have no provider wired and are
 * recorded as logged, never delivered).
 */

export const driverCommunicationRouter = Router();
driverCommunicationRouter.use(requireAuth, tenantContext, idempotency);

const preferencesSchema = z.object({
  channel: z.enum(['sms', 'email', 'app']).optional(),
  quiet_hours_start: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable()
    .optional(),
  quiet_hours_end: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable()
    .optional(),
  language: z.string().min(2).max(10).optional(),
  opted_out: z.boolean().optional(),
});

const templateSchema = z.object({
  kind: z.enum([
    'pickup_reminder',
    'delivery_reminder',
    'document_reminder',
    'status_update',
    'custom',
  ]),
  channel: z.enum(['sms', 'email', 'app']),
  subject: z.string().max(500).nullable().optional(),
  body: z.string().min(1).max(5000),
});

const messageSchema = z.object({
  driver_id: z.string().uuid(),
  load_id: z.string().uuid().nullable().optional(),
  template_id: z.string().uuid().nullable().optional(),
  kind: z.enum([
    'pickup_reminder',
    'delivery_reminder',
    'document_reminder',
    'status_update',
    'custom',
  ]),
  channel: z.enum(['sms', 'email', 'app']).optional(),
  scheduled_for: z.string().datetime({ offset: true }).nullable().optional(),
});

const reminderSchema = z.object({
  load_id: z.string().uuid(),
  kind: z.enum(['pickup_reminder', 'delivery_reminder', 'document_reminder']),
  driver_id: z.string().uuid(),
});

driverCommunicationRouter.get(
  '/drivers/:id/preferences',
  requirePermission('communications:view'),
  async (req: Request, res: Response) => {
    const prefs = await getPreferences(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: prefs });
  },
);

driverCommunicationRouter.put(
  '/drivers/:id/preferences',
  requirePermission('communications:manage'),
  validateBody(preferencesSchema),
  async (req: Request, res: Response) => {
    const body = req.body as {
      channel?: MessageChannel;
      quiet_hours_start?: string | null;
      quiet_hours_end?: string | null;
      language?: string;
      opted_out?: boolean;
    };
    const prefs = await upsertPreferences(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      body,
    );
    res.status(200).json({ data: prefs });
  },
);

driverCommunicationRouter.get(
  '/communications/templates',
  requirePermission('communications:view'),
  async (req: Request, res: Response) => {
    const kind =
      typeof req.query.kind === 'string' && req.query.kind.length > 0 ? req.query.kind : undefined;
    const templates = await listTemplates(req.user!.organization_id, kind);
    res.status(200).json({ data: templates });
  },
);

driverCommunicationRouter.post(
  '/communications/templates',
  requirePermission('communications:manage'),
  validateBody(templateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as {
      kind: MessageKind;
      channel: MessageChannel;
      subject?: string | null;
      body: string;
    };
    const template = await createTemplate(req.user!.organization_id, req.user!.id, body);
    res.status(201).json({ data: template });
  },
);

driverCommunicationRouter.post(
  '/communications/templates/:id/approve',
  requirePermission('communications:manage'),
  async (req: Request, res: Response) => {
    const template = await approveTemplate(req.user!.organization_id, req.user!.id, req.params.id);
    res.status(200).json({ data: template });
  },
);

driverCommunicationRouter.get(
  '/communications/driver-messages',
  requirePermission('communications:view'),
  async (req: Request, res: Response) => {
    const filters: { driver_id?: string; load_id?: string; status?: string } = {};
    if (typeof req.query.driver_id === 'string') filters.driver_id = req.query.driver_id;
    if (typeof req.query.load_id === 'string') filters.load_id = req.query.load_id;
    if (typeof req.query.status === 'string') filters.status = req.query.status;
    const messages = await listDriverMessages(req.user!.organization_id, filters);
    res.status(200).json({ data: messages });
  },
);

driverCommunicationRouter.get(
  '/communications/driver-messages/:id',
  requirePermission('communications:view'),
  async (req: Request, res: Response) => {
    const message = await getDriverMessage(req.user!.organization_id, req.params.id);
    if (!message) throw notFound('Driver message not found');
    res.status(200).json({ data: message });
  },
);

driverCommunicationRouter.post(
  '/communications/driver-messages',
  requirePermission('communications:manage'),
  validateBody(messageSchema),
  async (req: Request, res: Response) => {
    const body = req.body as {
      driver_id: string;
      load_id?: string | null;
      template_id?: string | null;
      kind: MessageKind;
      channel?: MessageChannel;
      scheduled_for?: string | null;
    };
    const message = await createDriverMessage(req.user!.organization_id, req.user!.id, body);
    res.status(201).json({ data: message });
  },
);

driverCommunicationRouter.post(
  '/communications/reminders',
  requirePermission('communications:manage'),
  validateBody(reminderSchema),
  async (req: Request, res: Response) => {
    const body = req.body as {
      load_id: string;
      kind: 'pickup_reminder' | 'delivery_reminder' | 'document_reminder';
      driver_id: string;
    };
    const message = await scheduleReminder(
      req.user!.organization_id,
      req.user!.id,
      body.load_id,
      body.kind,
      body.driver_id,
    );
    res.status(201).json({ data: message });
  },
);

driverCommunicationRouter.post(
  '/communications/driver-messages/:id/request-approval',
  requirePermission('communications:manage'),
  async (req: Request, res: Response) => {
    const result = await requestDriverMessageApproval(
      req.user!.organization_id,
      req.user!.id,
      req.user!.email,
      req.params.id,
    );
    res.status(200).json({ data: result });
  },
);

driverCommunicationRouter.post(
  '/communications/driver-messages/:id/cancel',
  requirePermission('communications:manage'),
  async (req: Request, res: Response) => {
    const message = await cancelDriverMessage(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
    );
    res.status(200).json({ data: message });
  },
);

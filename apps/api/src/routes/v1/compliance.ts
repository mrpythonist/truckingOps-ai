import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  completeTask,
  createDocument,
  createTask,
  dismissTask,
  escalateTask,
  evaluateCompliance,
  getQualificationFile,
  getTask,
  listDocuments,
  listEvaluations,
  listTasks,
  prepareAuditPack,
  startTask,
  type DocumentKind,
  type TaskKind,
} from '../../services/complianceService';

/**
 * Compliance monitoring routes (v0.8.1): compliance documents,
 * evaluations, tasks, driver qualification files, audit packs,
 * human escalation.
 *
 * FLAG ONLY, NEVER CERTIFY. Nothing here produces a compliance
 * verdict or clears a driver for dispatch. Evaluation creates tasks
 * for a human; escalation opens a `compliance_flag` exception for a
 * named owner.
 */

export const complianceRouter = Router();
complianceRouter.use(requireAuth, tenantContext, idempotency);

const documentKinds = [
  'cdl',
  'medical_certificate',
  'drug_test',
  'vehicle_registration',
  'vehicle_insurance',
  'annual_inspection',
  'other',
] as const;

const taskKinds = [
  'cdl_renewal',
  'medical_renewal',
  'drug_test',
  'registration_renewal',
  'insurance_renewal',
  'inspection_due',
  'dqf_review',
  'audit_preparation',
] as const;

const documentSchema = z.object({
  driver_id: z.string().uuid().nullable().optional(),
  truck_id: z.string().uuid().nullable().optional(),
  trailer_id: z.string().uuid().nullable().optional(),
  kind: z.enum(documentKinds),
  document_number: z.string().max(200).nullable().optional(),
  issued_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  expiry_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  document_id: z.string().uuid().nullable().optional(),
});

const taskSchema = z.object({
  driver_id: z.string().uuid().nullable().optional(),
  truck_id: z.string().uuid().nullable().optional(),
  trailer_id: z.string().uuid().nullable().optional(),
  compliance_document_id: z.string().uuid().nullable().optional(),
  kind: z.enum(taskKinds),
  title: z.string().min(1).max(500),
  detail: z.record(z.unknown()).optional(),
  owner_id: z.string().uuid().nullable().optional(),
  due_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});

const escalateSchema = z.object({
  owner_id: z.string().uuid().nullable().optional(),
  note: z.string().min(1).max(2000),
});

/** POST /v1/compliance/evaluate — run an evaluation for the organization. */
complianceRouter.post(
  '/compliance/evaluate',
  requirePermission('compliance:manage'),
  async (req: Request, res: Response) => {
    const evaluation = await evaluateCompliance(req.user!.organization_id, req.user!.id);
    res.status(201).json({ data: evaluation });
  },
);

/** GET /v1/compliance/evaluations — evaluation history (latest first). */
complianceRouter.get(
  '/compliance/evaluations',
  requirePermission('compliance:view'),
  async (req: Request, res: Response) => {
    const rows = await listEvaluations(req.user!.organization_id);
    res.status(200).json({ data: rows });
  },
);

/** POST /v1/compliance/documents — record a compliance document. */
complianceRouter.post(
  '/compliance/documents',
  requirePermission('compliance:manage'),
  validateBody(documentSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof documentSchema>;
    const doc = await createDocument(req.user!.organization_id, req.user!.id, {
      driver_id: body.driver_id ?? null,
      truck_id: body.truck_id ?? null,
      trailer_id: body.trailer_id ?? null,
      kind: body.kind as DocumentKind,
      document_number: body.document_number ?? null,
      issued_date: body.issued_date ?? null,
      expiry_date: body.expiry_date ?? null,
      document_id: body.document_id ?? null,
    });
    res.status(201).json({ data: doc });
  },
);

/** GET /v1/compliance/documents — list documents, filter by subject or kind. */
complianceRouter.get(
  '/compliance/documents',
  requirePermission('compliance:view'),
  async (req: Request, res: Response) => {
    const rows = await listDocuments(req.user!.organization_id, {
      driver_id: typeof req.query.driver_id === 'string' ? req.query.driver_id : undefined,
      truck_id: typeof req.query.truck_id === 'string' ? req.query.truck_id : undefined,
      trailer_id: typeof req.query.trailer_id === 'string' ? req.query.trailer_id : undefined,
      kind: typeof req.query.kind === 'string' ? req.query.kind : undefined,
    });
    res.status(200).json({ data: rows });
  },
);

/** POST /v1/compliance/tasks — create a manual compliance task. */
complianceRouter.post(
  '/compliance/tasks',
  requirePermission('compliance:manage'),
  validateBody(taskSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof taskSchema>;
    const task = await createTask(req.user!.organization_id, req.user!.id, {
      driver_id: body.driver_id ?? null,
      truck_id: body.truck_id ?? null,
      trailer_id: body.trailer_id ?? null,
      compliance_document_id: body.compliance_document_id ?? null,
      kind: body.kind as TaskKind,
      title: body.title,
      detail: body.detail as Record<string, unknown> | undefined,
      owner_id: body.owner_id ?? null,
      due_date: body.due_date ?? null,
    });
    res.status(201).json({ data: task });
  },
);

/** GET /v1/compliance/tasks — list tasks, filter by status, owner, kind. */
complianceRouter.get(
  '/compliance/tasks',
  requirePermission('compliance:view'),
  async (req: Request, res: Response) => {
    const rows = await listTasks(req.user!.organization_id, {
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      owner_id: typeof req.query.owner_id === 'string' ? req.query.owner_id : undefined,
      kind: typeof req.query.kind === 'string' ? req.query.kind : undefined,
    });
    res.status(200).json({ data: rows });
  },
);

/** GET /v1/compliance/tasks/:id — one task. */
complianceRouter.get(
  '/compliance/tasks/:id',
  requirePermission('compliance:view'),
  async (req: Request, res: Response) => {
    const task = await getTask(req.user!.organization_id, req.params.id);
    if (!task) throw notFound('Compliance task not found');
    res.status(200).json({ data: task });
  },
);

/** POST /v1/compliance/tasks/:id/start — open -> in_progress. */
complianceRouter.post(
  '/compliance/tasks/:id/start',
  requirePermission('compliance:manage'),
  async (req: Request, res: Response) => {
    const task = await startTask(req.user!.organization_id, req.user!.id, req.params.id);
    res.status(200).json({ data: task });
  },
);

/** POST /v1/compliance/tasks/:id/complete — open/in_progress -> done. */
complianceRouter.post(
  '/compliance/tasks/:id/complete',
  requirePermission('compliance:manage'),
  async (req: Request, res: Response) => {
    const task = await completeTask(req.user!.organization_id, req.user!.id, req.params.id);
    res.status(200).json({ data: task });
  },
);

/** POST /v1/compliance/tasks/:id/dismiss — open/in_progress -> dismissed. */
complianceRouter.post(
  '/compliance/tasks/:id/dismiss',
  requirePermission('compliance:manage'),
  async (req: Request, res: Response) => {
    const task = await dismissTask(req.user!.organization_id, req.user!.id, req.params.id);
    res.status(200).json({ data: task });
  },
);

/** POST /v1/compliance/tasks/:id/escalate — open a compliance_flag exception for a named owner. */
complianceRouter.post(
  '/compliance/tasks/:id/escalate',
  requirePermission('compliance:manage'),
  validateBody(escalateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof escalateSchema>;
    const result = await escalateTask(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      body.owner_id ?? null,
      body.note,
    );
    res.status(200).json({ data: { ...result.task, exception_id: result.exception_id } });
  },
);

/** GET /v1/compliance/drivers/:id/qualification-file — the DQF checklist, not a verdict. */
complianceRouter.get(
  '/compliance/drivers/:id/qualification-file',
  requirePermission('compliance:view'),
  async (req: Request, res: Response) => {
    const file = await getQualificationFile(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: file });
  },
);

/** GET /v1/compliance/audit-pack — documents, tasks, and open exceptions for a human auditor. */
complianceRouter.get(
  '/compliance/audit-pack',
  requirePermission('compliance:view'),
  async (req: Request, res: Response) => {
    const pack = await prepareAuditPack(req.user!.organization_id);
    res.status(200).json({ data: pack });
  },
);

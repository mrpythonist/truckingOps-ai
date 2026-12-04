import { Router, type Request, type Response } from 'express';
import { z, type ZodObject, type ZodRawShape } from 'zod';
import { query, queryOne } from '../../db';
import { conflict, notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';

/**
 * Fleet and commercial-party CRUD (v0.3.1). One table-driven resource
 * definition per table; every query is scoped to the session organization
 * and soft-deleted rows are hidden. Trailers are covered by the
 * trucks:view / trucks:manage permissions and customers by
 * brokers:view / brokers:manage, as seeded in migration 001.
 * Mutations are written to the audit log.
 */
export const fleetRouter = Router();

fleetRouter.use(requireAuth, tenantContext, idempotency);

const dateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a date (YYYY-MM-DD)')
  .nullable()
  .optional();

const statusEnum = (values: [string, ...string[]]) => z.enum(values).optional();

interface ResourceConfig {
  /** URL segment, e.g. 'fleets'. */
  name: string;
  /** Singular noun for responses and audit actions, e.g. 'fleet'. */
  singular: string;
  table: string;
  columns: string;
  viewPermission: string;
  managePermission: string;
  createSchema: ZodObject<ZodRawShape>;
  /** Message for a unique-violation (unit number) conflict. */
  uniqueMessage?: string;
  /** Optional extra list filter: status and/or fleet_id from the query. */
  listFilter?: (req: Request) => { clause: string; params: unknown[] };
}

function pagination(req: Request): { page: number; perPage: number; offset: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

async function assertFleetInTenant(fleetId: unknown, organizationId: string): Promise<void> {
  if (fleetId === null || fleetId === undefined) return;
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM fleets WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [fleetId, organizationId],
  );
  if (!row) throw validationError('Unknown fleet');
}

function defineResource(cfg: ResourceConfig): void {
  const base = `/${cfg.name}`;

  fleetRouter.get(
    base,
    requirePermission(cfg.viewPermission),
    async (req: Request, res: Response) => {
      const { page, perPage, offset } = pagination(req);
      const filter = cfg.listFilter?.(req) ?? { clause: '', params: [] as unknown[] };
      const whereParams: unknown[] = [req.user!.organization_id, ...filter.params];
      const whereClause = `WHERE organization_id = $1 AND deleted_at IS NULL ${filter.clause}`;
      const rows = await query<Record<string, unknown>>(
        `SELECT ${cfg.columns} FROM ${cfg.table} ${whereClause}
       ORDER BY created_at DESC LIMIT $${whereParams.length + 1} OFFSET $${whereParams.length + 2}`,
        [...whereParams, perPage, offset],
      );
      const totalRow = await query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM ${cfg.table} ${whereClause}`,
        whereParams,
      );
      const total = Number(totalRow[0]?.count ?? 0);
      res.status(200).json({
        data: rows,
        pagination: { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) },
      });
    },
  );

  fleetRouter.get(
    `${base}/:id`,
    requirePermission(cfg.viewPermission),
    async (req: Request, res: Response) => {
      const row = await queryOne<Record<string, unknown>>(
        `SELECT ${cfg.columns} FROM ${cfg.table}
         WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.user!.organization_id],
      );
      if (!row) throw notFound(`${cfg.singular} not found`);
      res.status(200).json({ [cfg.singular]: row });
    },
  );

  fleetRouter.post(
    base,
    requirePermission(cfg.managePermission),
    validateBody(cfg.createSchema),
    async (req: Request, res: Response) => {
      const body = req.body as Record<string, unknown>;
      await assertFleetInTenant(body.fleet_id, req.user!.organization_id);
      const keys = Object.keys(body);
      const values = Object.values(body);
      try {
        const row = await queryOne<Record<string, unknown>>(
          `INSERT INTO ${cfg.table} (organization_id, ${keys.join(', ')})
           VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')})
           RETURNING ${cfg.columns}`,
          [req.user!.organization_id, ...values],
        );
        await audit({
          organization_id: req.user!.organization_id,
          user_id: req.user!.id,
          actor_type: 'user',
          actor_id: req.user!.id,
          action: `${cfg.singular}.create`,
          subject_type: cfg.singular,
          subject_id: row?.id as string | undefined,
          details: { [cfg.singular]: row?.id },
          ip_address: req.ip,
        });
        res.status(201).json({ [cfg.singular]: row });
      } catch (err) {
        if ((err as { code?: string }).code === '23505' && cfg.uniqueMessage) {
          throw conflict(cfg.uniqueMessage);
        }
        throw err;
      }
    },
  );

  const updateSchema = cfg.createSchema.partial();
  fleetRouter.patch(
    `${base}/:id`,
    requirePermission(cfg.managePermission),
    validateBody(updateSchema),
    async (req: Request, res: Response) => {
      const body = req.body as Record<string, unknown>;
      await assertFleetInTenant(body.fleet_id, req.user!.organization_id);
      const entries = Object.entries(body).filter(([, v]) => v !== undefined);
      const existing = await queryOne<Record<string, unknown>>(
        `SELECT ${cfg.columns} FROM ${cfg.table}
         WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.user!.organization_id],
      );
      if (!existing) throw notFound(`${cfg.singular} not found`);
      if (entries.length === 0) {
        res.status(200).json({ [cfg.singular]: existing });
        return;
      }
      const sets = entries.map(([k], i) => `${k} = $${i + 1}`);
      const values = entries.map(([, v]) => v);
      values.push(req.params.id, req.user!.organization_id);
      try {
        const row = await queryOne<Record<string, unknown>>(
          `UPDATE ${cfg.table} SET ${sets.join(', ')}, updated_at = now()
           WHERE id = $${values.length - 1} AND organization_id = $${values.length}
             AND deleted_at IS NULL
           RETURNING ${cfg.columns}`,
          values,
        );
        await audit({
          organization_id: req.user!.organization_id,
          user_id: req.user!.id,
          actor_type: 'user',
          actor_id: req.user!.id,
          action: `${cfg.singular}.update`,
          subject_type: cfg.singular,
          subject_id: req.params.id,
          details: { changed_fields: entries.map(([k]) => k) },
          ip_address: req.ip,
        });
        res.status(200).json({ [cfg.singular]: row });
      } catch (err) {
        if ((err as { code?: string }).code === '23505' && cfg.uniqueMessage) {
          throw conflict(cfg.uniqueMessage);
        }
        throw err;
      }
    },
  );

  fleetRouter.delete(
    `${base}/:id`,
    requirePermission(cfg.managePermission),
    async (req: Request, res: Response) => {
      const row = await queryOne<{ id: string }>(
        `UPDATE ${cfg.table} SET deleted_at = now(), updated_at = now()
         WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL RETURNING id`,
        [req.params.id, req.user!.organization_id],
      );
      if (!row) throw notFound(`${cfg.singular} not found`);
      await audit({
        organization_id: req.user!.organization_id,
        user_id: req.user!.id,
        actor_type: 'user',
        actor_id: req.user!.id,
        action: `${cfg.singular}.delete`,
        subject_type: cfg.singular,
        subject_id: req.params.id,
        ip_address: req.ip,
      });
      res.status(200).json({ deleted: true, id: row.id });
    },
  );
}

const statusFilter = (req: Request): { clause: string; params: unknown[] } => {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (typeof req.query.status === 'string') {
    params.push(req.query.status);
    clauses.push(`status = $${params.length + 1}`);
  }
  if (typeof req.query.fleet_id === 'string') {
    params.push(req.query.fleet_id);
    clauses.push(`fleet_id = $${params.length + 1}`);
  }
  return { clause: clauses.length > 0 ? `AND ${clauses.join(' AND ')}` : '', params };
};

defineResource({
  name: 'fleets',
  singular: 'fleet',
  table: 'fleets',
  columns: 'id, organization_id, name, created_at, updated_at',
  viewPermission: 'fleets:view',
  managePermission: 'fleets:manage',
  createSchema: z.object({ name: z.string().min(1).max(200) }),
});

defineResource({
  name: 'trucks',
  singular: 'truck',
  table: 'trucks',
  columns:
    'id, organization_id, fleet_id, unit_number, vin, make, model, year, license_plate, status, created_at, updated_at',
  viewPermission: 'trucks:view',
  managePermission: 'trucks:manage',
  createSchema: z.object({
    fleet_id: z.string().uuid().nullable().optional(),
    unit_number: z.string().min(1).max(50),
    vin: z.string().max(50).nullable().optional(),
    make: z.string().max(100).nullable().optional(),
    model: z.string().max(100).nullable().optional(),
    year: z.number().int().min(1900).max(2100).nullable().optional(),
    license_plate: z.string().max(20).nullable().optional(),
    status: statusEnum(['active', 'maintenance', 'out_of_service', 'retired']),
  }),
  uniqueMessage: 'A truck with this unit number already exists',
  listFilter: statusFilter,
});

defineResource({
  name: 'trailers',
  singular: 'trailer',
  table: 'trailers',
  columns:
    'id, organization_id, fleet_id, unit_number, trailer_type, status, created_at, updated_at',
  viewPermission: 'trucks:view',
  managePermission: 'trucks:manage',
  createSchema: z.object({
    fleet_id: z.string().uuid().nullable().optional(),
    unit_number: z.string().min(1).max(50),
    trailer_type: z
      .enum(['dry van', 'reefer', 'flatbed', 'step deck', 'other'])
      .nullable()
      .optional(),
    status: statusEnum(['active', 'maintenance', 'out_of_service', 'retired']),
  }),
  uniqueMessage: 'A trailer with this unit number already exists',
  listFilter: statusFilter,
});

defineResource({
  name: 'drivers',
  singular: 'driver',
  table: 'drivers',
  columns:
    'id, organization_id, first_name, last_name, email, phone, cdl_number, cdl_state, cdl_expiry, medical_cert_expiry, status, created_at, updated_at',
  viewPermission: 'drivers:view',
  managePermission: 'drivers:manage',
  createSchema: z.object({
    first_name: z.string().min(1).max(100),
    last_name: z.string().min(1).max(100),
    email: z.string().email().max(255).nullable().optional(),
    phone: z.string().max(30).nullable().optional(),
    cdl_number: z.string().max(50).nullable().optional(),
    cdl_state: z.string().length(2).nullable().optional(),
    cdl_expiry: dateString,
    medical_cert_expiry: dateString,
    status: statusEnum(['active', 'inactive', 'on_leave']),
  }),
  listFilter: (req) => {
    if (typeof req.query.status === 'string') {
      return { clause: 'AND status = $2', params: [req.query.status] };
    }
    return { clause: '', params: [] };
  },
});

defineResource({
  name: 'brokers',
  singular: 'broker',
  table: 'brokers',
  columns:
    'id, organization_id, name, mc_number, email, phone, billing_email, payment_terms_days, quick_pay_terms, factoring_notes, created_at, updated_at',
  viewPermission: 'brokers:view',
  managePermission: 'brokers:manage',
  createSchema: z.object({
    name: z.string().min(1).max(200),
    mc_number: z.string().max(20).nullable().optional(),
    email: z.string().email().max(255).nullable().optional(),
    phone: z.string().max(30).nullable().optional(),
    billing_email: z.string().email().max(255).nullable().optional(),
    payment_terms_days: z.number().int().min(0).max(365).nullable().optional(),
    quick_pay_terms: z.string().max(200).nullable().optional(),
    factoring_notes: z.string().max(2000).nullable().optional(),
  }),
});

defineResource({
  name: 'customers',
  singular: 'customer',
  table: 'customers',
  columns:
    'id, organization_id, name, contact_name, email, phone, billing_email, payment_terms_days, created_at, updated_at',
  viewPermission: 'brokers:view',
  managePermission: 'brokers:manage',
  createSchema: z.object({
    name: z.string().min(1).max(200),
    contact_name: z.string().max(200).nullable().optional(),
    email: z.string().email().max(255).nullable().optional(),
    phone: z.string().max(30).nullable().optional(),
    billing_email: z.string().email().max(255).nullable().optional(),
    payment_terms_days: z.number().int().min(0).max(365).nullable().optional(),
  }),
});

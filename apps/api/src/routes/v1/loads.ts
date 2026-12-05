import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { query, queryOne, withTransaction } from '../../db';
import { conflict, notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import { getLoadCollectionSummary } from '../../services/documentCollection';
import { getLoadPaperwork, refreshLoadDiscrepancies } from '../../services/documentMatching';

/**
 * Load management (v0.4.3): manual creation, editing, status transitions,
 * broker/driver/truck association, stops, history, search and filtering.
 *
 * Loads created by the intake agent (v0.4.4) go through the same table
 * with status `pending_approval`; this route is the human side. Approval
 * of a draft load happens ONLY through the approval center
 * (`POST /v1/approvals/:id/decide`, MFA step-up) — the status endpoint
 * here refuses `pending_approval -> approved` and says so.
 */

export const loadsRouter = Router();

loadsRouter.use(requireAuth, tenantContext, idempotency);

function pagination(req: Request): { page: number; perPage: number; offset: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

const STOP_COLUMNS = `id, load_id, stop_type, sequence, name, address, appointment_at,
  arrived_at, departed_at, reference_numbers, notes, created_at, updated_at`;

const LOAD_COLUMNS = `l.id, l.organization_id, l.broker_id, l.customer_id, l.driver_id,
  l.truck_id, l.trailer_id, l.load_number, l.status, l.equipment_type, l.commodity,
  l.weight_lbs, l.pieces, l.pickup_date, l.delivery_date, l.line_haul_cents,
  l.fuel_surcharge_cents, l.accessorial_cents, l.total_rate_cents, l.currency,
  l.payment_terms_days, l.source_message_id, l.source_document_id,
  l.extraction_confidence, l.created_by, l.approved_by, l.approved_at,
  l.created_at, l.updated_at,
  b.name AS broker_name,
  TRIM(d.first_name || ' ' || COALESCE(d.last_name, '')) AS driver_name,
  t.unit_number AS truck_unit_number`;

const LOAD_FROM = `FROM loads l
  LEFT JOIN brokers b ON b.id = l.broker_id
  LEFT JOIN drivers d ON d.id = l.driver_id
  LEFT JOIN trucks t ON t.id = l.truck_id`;

interface LoadRow extends Record<string, unknown> {
  id: string;
  status: string;
}

async function assertAssociation(
  table: string,
  id: string | null | undefined,
  organizationId: string,
  label: string,
): Promise<void> {
  if (id === null || id === undefined) return;
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM ${table} WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [id, organizationId],
  );
  if (!row) throw validationError(`Unknown ${label}: ${id}`);
}

const stopInput = z
  .object({
    city: z.string().min(1).max(100),
    state: z.string().regex(/^[A-Z]{2}$/, 'State must be a 2-letter code'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a date (YYYY-MM-DD)'),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/, 'Expected a time (HH:MM)')
      .optional(),
    name: z.string().max(200).optional(),
    notes: z.string().max(2000).optional(),
  })
  .strict();

const createSchema = z
  .object({
    load_number: z.string().min(1).max(50).optional(),
    broker_id: z.string().uuid().optional(),
    customer_id: z.string().uuid().optional(),
    driver_id: z.string().uuid().optional(),
    truck_id: z.string().uuid().optional(),
    trailer_id: z.string().uuid().optional(),
    equipment_type: z.string().max(100).optional(),
    commodity: z.string().max(200).optional(),
    weight_lbs: z.number().int().positive().optional(),
    pieces: z.number().int().positive().optional(),
    pickup: stopInput.optional(),
    delivery: stopInput.optional(),
    line_haul_cents: z.number().int().nonnegative().optional(),
    fuel_surcharge_cents: z.number().int().nonnegative().optional(),
    accessorial_cents: z.number().int().nonnegative().optional(),
    total_rate_cents: z.number().int().nonnegative().optional(),
    currency: z.string().length(3).optional(),
    payment_terms_days: z.number().int().nonnegative().optional(),
  })
  .strict();

const patchSchema = z
  .object({
    load_number: z.string().min(1).max(50).nullable().optional(),
    broker_id: z.string().uuid().nullable().optional(),
    customer_id: z.string().uuid().nullable().optional(),
    driver_id: z.string().uuid().nullable().optional(),
    truck_id: z.string().uuid().nullable().optional(),
    trailer_id: z.string().uuid().nullable().optional(),
    equipment_type: z.string().max(100).nullable().optional(),
    commodity: z.string().max(200).nullable().optional(),
    weight_lbs: z.number().int().positive().nullable().optional(),
    pieces: z.number().int().positive().nullable().optional(),
    pickup: stopInput.optional(),
    delivery: stopInput.optional(),
    line_haul_cents: z.number().int().nonnegative().nullable().optional(),
    fuel_surcharge_cents: z.number().int().nonnegative().nullable().optional(),
    accessorial_cents: z.number().int().nonnegative().nullable().optional(),
    total_rate_cents: z.number().int().nonnegative().nullable().optional(),
    payment_terms_days: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();

function stopDateTime(stop: z.infer<typeof stopInput>): string {
  return `${stop.date}T${stop.time ?? '00:00'}:00Z`;
}

export function checkRateArithmetic(
  lineHaul: number | null | undefined,
  fuel: number | null | undefined,
  accessorial: number | null | undefined,
  total: number | null | undefined,
): void {
  const hasComponents = lineHaul != null || fuel != null || accessorial != null;
  if (total == null) {
    if (hasComponents) {
      throw validationError('total_rate_cents is required when rate components are provided');
    }
    return;
  }
  const sum = (lineHaul ?? 0) + (fuel ?? 0) + (accessorial ?? 0);
  if (hasComponents && sum !== total) {
    throw validationError(
      `Rate components do not add up: line haul (${lineHaul ?? 0}) + fuel (${fuel ?? 0}) + accessorial (${accessorial ?? 0}) = ${sum}, not total (${total})`,
    );
  }
}

/** Normalize a timestamptz (Date from pg) or ISO string to a comparable ISO string. */
function asIso(value: string | Date | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return value;
}

export function checkDateOrder(
  pickup: string | Date | null | undefined,
  delivery: string | Date | null | undefined,
): void {
  const pickupIso = asIso(pickup);
  const deliveryIso = asIso(delivery);
  if (pickupIso && deliveryIso && deliveryIso < pickupIso) {
    throw validationError(`Delivery date ${deliveryIso} is before pickup date ${pickupIso}`);
  }
}

async function getLoad(organizationId: string, id: string): Promise<LoadRow> {
  const row = await queryOne<LoadRow>(
    `SELECT ${LOAD_COLUMNS} ${LOAD_FROM} WHERE l.id = $1 AND l.organization_id = $2 AND l.deleted_at IS NULL`,
    [id, organizationId],
  );
  if (!row) throw notFound('Load not found');
  return row;
}

async function getLoadForRequest(req: Request): Promise<LoadRow> {
  return getLoad(req.user!.organization_id, req.params.id);
}

async function getStops(loadId: string): Promise<Record<string, unknown>[]> {
  return query<Record<string, unknown>>(
    `SELECT ${STOP_COLUMNS} FROM load_stops WHERE load_id = $1 ORDER BY stop_type, sequence`,
    [loadId],
  );
}

async function upsertStop(
  client: PoolClient,
  organizationId: string,
  loadId: string,
  stopType: 'pickup' | 'delivery',
  stop: z.infer<typeof stopInput>,
): Promise<void> {
  const existing = await client.query(
    `SELECT id FROM load_stops WHERE load_id = $1 AND stop_type = $2 AND sequence = 1`,
    [loadId, stopType],
  );
  const address = JSON.stringify({ city: stop.city, state: stop.state });
  if (existing.rows.length > 0) {
    await client.query(
      `UPDATE load_stops SET name = $1, address = $2, appointment_at = $3, notes = $4, updated_at = now() WHERE id = $5`,
      [stop.name ?? null, address, stopDateTime(stop), stop.notes ?? null, existing.rows[0].id],
    );
  } else {
    await client.query(
      `INSERT INTO load_stops (organization_id, load_id, stop_type, sequence, name, address, appointment_at, notes)
       VALUES ($1, $2, $3, 1, $4, $5, $6, $7)`,
      [
        organizationId,
        loadId,
        stopType,
        stop.name ?? null,
        address,
        stopDateTime(stop),
        stop.notes ?? null,
      ],
    );
  }
}

async function auditLoad(
  req: Request,
  action: string,
  loadId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await audit({
    organization_id: req.user!.organization_id,
    user_id: req.user!.id,
    actor_type: 'user',
    actor_id: req.user!.id,
    action,
    subject_type: 'load',
    subject_id: loadId,
    details,
    ip_address: req.ip,
  });
}

// --- List and search ---

loadsRouter.get('/', requirePermission('loads:view'), async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req);
  const conditions = ['l.organization_id = $1', 'l.deleted_at IS NULL'];
  const params: unknown[] = [req.user!.organization_id];
  const add = (clause: string, value: unknown): void => {
    params.push(value);
    conditions.push(clause.replace('$?', `$${params.length}`));
  };
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  const brokerId = typeof req.query.broker_id === 'string' ? req.query.broker_id : null;
  const driverId = typeof req.query.driver_id === 'string' ? req.query.driver_id : null;
  const truckId = typeof req.query.truck_id === 'string' ? req.query.truck_id : null;
  const loadNumber = typeof req.query.load_number === 'string' ? req.query.load_number : null;
  const from = typeof req.query.from === 'string' ? req.query.from : null;
  const to = typeof req.query.to === 'string' ? req.query.to : null;
  const search = typeof req.query.search === 'string' ? req.query.search : null;
  if (status) add('l.status = $?', status);
  if (brokerId) add('l.broker_id = $?', brokerId);
  if (driverId) add('l.driver_id = $?', driverId);
  if (truckId) add('l.truck_id = $?', truckId);
  if (loadNumber) add('l.load_number ILIKE $?', `%${loadNumber}%`);
  if (from) add('l.pickup_date >= $?', from);
  if (to) add('l.pickup_date <= $?', to);
  if (search) {
    params.push(`%${search}%`);
    conditions.push(
      `(l.load_number ILIKE $${params.length} OR l.commodity ILIKE $${params.length} OR b.name ILIKE $${params.length})`,
    );
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const rows = await query<Record<string, unknown>>(
    `SELECT ${LOAD_COLUMNS} ${LOAD_FROM} ${where}
     ORDER BY l.pickup_date DESC NULLS LAST, l.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, perPage, offset],
  );
  const totalRow = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count ${LOAD_FROM} ${where}`,
    params,
  );
  res.status(200).json({
    data: rows,
    pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
  });
});

// --- Create ---

loadsRouter.post(
  '/',
  requirePermission('loads:create'),
  validateBody(createSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof createSchema>;
    const orgId = req.user!.organization_id;
    await assertAssociation('brokers', body.broker_id, orgId, 'broker');
    await assertAssociation('customers', body.customer_id, orgId, 'customer');
    await assertAssociation('drivers', body.driver_id, orgId, 'driver');
    await assertAssociation('trucks', body.truck_id, orgId, 'truck');
    await assertAssociation('trailers', body.trailer_id, orgId, 'trailer');
    checkRateArithmetic(
      body.line_haul_cents,
      body.fuel_surcharge_cents,
      body.accessorial_cents,
      body.total_rate_cents,
    );
    const pickupAt = body.pickup ? stopDateTime(body.pickup) : null;
    const deliveryAt = body.delivery ? stopDateTime(body.delivery) : null;
    checkDateOrder(pickupAt, deliveryAt);
    const load = await withTransaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO loads
           (organization_id, broker_id, customer_id, driver_id, truck_id, trailer_id,
            load_number, status, equipment_type, commodity, weight_lbs, pieces,
            pickup_date, delivery_date, line_haul_cents, fuel_surcharge_cents,
            accessorial_cents, total_rate_cents, currency, payment_terms_days,
            idempotency_key, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
         RETURNING id`,
        [
          orgId,
          body.broker_id ?? null,
          body.customer_id ?? null,
          body.driver_id ?? null,
          body.truck_id ?? null,
          body.trailer_id ?? null,
          body.load_number ?? null,
          body.equipment_type ?? null,
          body.commodity ?? null,
          body.weight_lbs ?? null,
          body.pieces ?? null,
          pickupAt,
          deliveryAt,
          body.line_haul_cents ?? null,
          body.fuel_surcharge_cents ?? null,
          body.accessorial_cents ?? null,
          body.total_rate_cents ?? null,
          body.currency ?? 'USD',
          body.payment_terms_days ?? null,
          `manual-${randomUUID()}`,
          req.user!.id,
        ],
      );
      const loadId = inserted.rows[0].id as string;
      if (body.pickup) await upsertStop(client, orgId, loadId, 'pickup', body.pickup);
      if (body.delivery) await upsertStop(client, orgId, loadId, 'delivery', body.delivery);
      if (body.line_haul_cents !== undefined && body.total_rate_cents !== undefined) {
        await client.query(
          `INSERT INTO rate_confirmations
             (organization_id, load_id, broker_id, line_haul_cents, fuel_surcharge_cents,
              accessorial_cents, total_rate_cents, currency, payment_terms_days, version, is_current)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,TRUE)`,
          [
            orgId,
            loadId,
            body.broker_id ?? null,
            body.line_haul_cents,
            body.fuel_surcharge_cents ?? 0,
            body.accessorial_cents ?? 0,
            body.total_rate_cents,
            body.currency ?? 'USD',
            body.payment_terms_days ?? null,
          ],
        );
      }
      return loadId;
    });
    await auditLoad(req, 'load.created', load, {
      load_number: body.load_number ?? null,
      manual: true,
    });
    const created = await getLoad(req.user!.organization_id, load);
    res.status(201).json({ data: created });
  },
);

// --- One load ---

loadsRouter.get('/:id', requirePermission('loads:view'), async (req: Request, res: Response) => {
  const load = await getLoadForRequest(req);
  const stops = await getStops(load.id);
  const rateConfirmation = await queryOne<Record<string, unknown>>(
    `SELECT id, rate_con_number, line_haul_cents, fuel_surcharge_cents, accessorial_cents,
            total_rate_cents, currency, payment_terms_days, version, is_current, document_id, created_at
     FROM rate_confirmations WHERE load_id = $1 AND is_current = TRUE ORDER BY version DESC LIMIT 1`,
    [load.id],
  );
  const documents = await query<Record<string, unknown>>(
    `SELECT id, type, original_filename, mime_type, size_bytes, malware_scan_status, created_at
     FROM documents WHERE load_id = $1 AND organization_id = $2 AND deleted_at IS NULL ORDER BY created_at`,
    [load.id, req.user!.organization_id],
  );
  res
    .status(200)
    .json({ data: { ...load, stops, rate_confirmation: rateConfirmation ?? null, documents } });
});

// --- Edit ---

const EDITABLE_STATUSES = ['draft', 'pending_approval', 'exception'];

loadsRouter.patch(
  '/:id',
  requirePermission('loads:edit'),
  validateBody(patchSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof patchSchema>;
    const orgId = req.user!.organization_id;
    const load = await getLoadForRequest(req);
    if (!EDITABLE_STATUSES.includes(load.status as string)) {
      throw conflict(
        `Load in status '${load.status}' cannot be edited directly; request a load change approval instead.`,
      );
    }
    await assertAssociation('brokers', body.broker_id, orgId, 'broker');
    await assertAssociation('customers', body.customer_id, orgId, 'customer');
    await assertAssociation('drivers', body.driver_id, orgId, 'driver');
    await assertAssociation('trucks', body.truck_id, orgId, 'truck');
    await assertAssociation('trailers', body.trailer_id, orgId, 'trailer');

    const merged = {
      load_number:
        body.load_number !== undefined ? body.load_number : (load.load_number as string | null),
      pickup_date: body.pickup ? stopDateTime(body.pickup) : (load.pickup_date as string | null),
      delivery_date: body.delivery
        ? stopDateTime(body.delivery)
        : (load.delivery_date as string | null),
      line_haul_cents:
        body.line_haul_cents !== undefined
          ? body.line_haul_cents
          : (load.line_haul_cents as number | null),
      fuel_surcharge_cents:
        body.fuel_surcharge_cents !== undefined
          ? body.fuel_surcharge_cents
          : (load.fuel_surcharge_cents as number | null),
      accessorial_cents:
        body.accessorial_cents !== undefined
          ? body.accessorial_cents
          : (load.accessorial_cents as number | null),
      total_rate_cents:
        body.total_rate_cents !== undefined
          ? body.total_rate_cents
          : (load.total_rate_cents as number | null),
    };
    checkDateOrder(merged.pickup_date, merged.delivery_date);
    checkRateArithmetic(
      merged.line_haul_cents,
      merged.fuel_surcharge_cents,
      merged.accessorial_cents,
      merged.total_rate_cents,
    );

    const sets: string[] = [];
    const params: unknown[] = [];
    const setField = (column: string, value: unknown): void => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (body.load_number !== undefined) setField('load_number', body.load_number);
    if (body.broker_id !== undefined) setField('broker_id', body.broker_id);
    if (body.customer_id !== undefined) setField('customer_id', body.customer_id);
    if (body.driver_id !== undefined) setField('driver_id', body.driver_id);
    if (body.truck_id !== undefined) setField('truck_id', body.truck_id);
    if (body.trailer_id !== undefined) setField('trailer_id', body.trailer_id);
    if (body.equipment_type !== undefined) setField('equipment_type', body.equipment_type);
    if (body.commodity !== undefined) setField('commodity', body.commodity);
    if (body.weight_lbs !== undefined) setField('weight_lbs', body.weight_lbs);
    if (body.pieces !== undefined) setField('pieces', body.pieces);
    if (body.pickup) setField('pickup_date', merged.pickup_date);
    if (body.delivery) setField('delivery_date', merged.delivery_date);
    if (body.line_haul_cents !== undefined) setField('line_haul_cents', body.line_haul_cents);
    if (body.fuel_surcharge_cents !== undefined)
      setField('fuel_surcharge_cents', body.fuel_surcharge_cents);
    if (body.accessorial_cents !== undefined) setField('accessorial_cents', body.accessorial_cents);
    if (body.total_rate_cents !== undefined) setField('total_rate_cents', body.total_rate_cents);
    if (body.payment_terms_days !== undefined)
      setField('payment_terms_days', body.payment_terms_days);

    await withTransaction(async (client) => {
      if (sets.length > 0) {
        params.push(load.id, orgId);
        await client.query(
          `UPDATE loads SET ${sets.join(', ')}, updated_at = now()
           WHERE id = $${params.length - 1} AND organization_id = $${params.length}`,
          params,
        );
      }
      if (body.pickup) await upsertStop(client, orgId, load.id, 'pickup', body.pickup);
      if (body.delivery) await upsertStop(client, orgId, load.id, 'delivery', body.delivery);
    });
    const changed = Object.keys(body);
    await auditLoad(req, 'load.updated', load.id, { changed_fields: changed });
    const updated = await getLoadForRequest(req);
    res.status(200).json({ data: updated });
  },
);

// --- Paperwork (v0.5.3) ---

loadsRouter.get(
  '/:id/paperwork',
  requirePermission('loads:view'),
  async (req: Request, res: Response) => {
    const paperwork = await getLoadPaperwork(req.user!.organization_id, req.params.id);
    res.status(200).json({
      data: {
        load: paperwork.load,
        items: paperwork.items,
        discrepancies: paperwork.discrepancies.map((d) => ({
          id: d.id,
          type: d.type,
          severity: d.severity,
          status: d.status,
          details: d.details,
          created_at: d.created_at,
        })),
        matched_documents: paperwork.matched_documents,
      },
    });
  },
);

/** POST /v1/loads/:id/discrepancies/refresh — recompute load-level discrepancies. */
loadsRouter.post(
  '/:id/discrepancies/refresh',
  requirePermission('loads:edit'),
  async (req: Request, res: Response) => {
    const rows = await refreshLoadDiscrepancies(
      req.user!.organization_id,
      req.params.id,
      req.user!.id,
    );
    res.status(200).json({
      data: rows.map((d) => ({
        id: d.id,
        type: d.type,
        severity: d.severity,
        status: d.status,
        details: d.details,
      })),
    });
  },
);

loadsRouter.get(
  '/:id/collection',
  requirePermission('loads:view'),
  async (req: Request, res: Response) => {
    const summary = await getLoadCollectionSummary(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: summary });
  },
);

// --- Status transitions ---

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  draft: ['pending_approval', 'cancelled'],
  pending_approval: ['cancelled'],
  approved: ['dispatched', 'cancelled'],
  dispatched: ['picked_up', 'cancelled'],
  picked_up: ['in_transit', 'cancelled'],
  in_transit: ['delivered', 'cancelled'],
  delivered: ['invoiced', 'cancelled'],
  invoiced: ['paid'],
  paid: [],
  cancelled: [],
  exception: ['draft', 'cancelled'],
};

const statusSchema = z.object({ status: z.string().min(1) });

loadsRouter.post(
  '/:id/status',
  requirePermission('loads:edit'),
  validateBody(statusSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof statusSchema>;
    const load = await getLoadForRequest(req);
    if (body.status === 'approved' && load.status === 'pending_approval') {
      throw conflict(
        'A pending load is approved only through the approval center (POST /v1/approvals/:id/decide), with MFA step-up — not through this endpoint.',
      );
    }
    const allowed = ALLOWED_TRANSITIONS[load.status as string] ?? [];
    if (!allowed.includes(body.status)) {
      throw conflict(`Cannot move a load from '${load.status}' to '${body.status}'`);
    }
    await query(
      `UPDATE loads SET status = $1, updated_at = now() WHERE id = $2 AND organization_id = $3`,
      [body.status, load.id, req.user!.organization_id],
    );
    await auditLoad(req, 'load.status_changed', load.id, { from: load.status, to: body.status });
    const updated = await getLoadForRequest(req);
    res.status(200).json({ data: updated });
  },
);

// --- Cancel ---

loadsRouter.post(
  '/:id/cancel',
  requirePermission('loads:edit'),
  async (req: Request, res: Response) => {
    const load = await getLoadForRequest(req);
    const allowed = ALLOWED_TRANSITIONS[load.status as string] ?? [];
    if (!allowed.includes('cancelled')) {
      throw conflict(`Cannot cancel a load in status '${load.status}'`);
    }
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE loads SET status = 'cancelled', updated_at = now() WHERE id = $1 AND organization_id = $2`,
        [load.id, req.user!.organization_id],
      );
      await client.query(
        `UPDATE workflow_executions SET status = 'cancelled', ended_at = now(), updated_at = now()
         WHERE load_id = $1 AND organization_id = $2 AND status IN ('running', 'awaiting_approval')`,
        [load.id, req.user!.organization_id],
      );
    });
    await auditLoad(req, 'load.cancelled', load.id, { from: load.status });
    const updated = await getLoadForRequest(req);
    res.status(200).json({ data: updated });
  },
);

// --- Stops ---

loadsRouter.get(
  '/:id/stops',
  requirePermission('loads:view'),
  async (req: Request, res: Response) => {
    const load = await getLoadForRequest(req);
    res.status(200).json({ data: await getStops(load.id) });
  },
);

const addStopSchema = z.object({
  stop_type: z.enum(['pickup', 'delivery']),
  sequence: z.number().int().positive(),
  name: z.string().max(200).optional(),
  city: z.string().min(1).max(100),
  state: z.string().regex(/^[A-Z]{2}$/),
  appointment_at: z.string().optional(),
  notes: z.string().max(2000).optional(),
});

loadsRouter.post(
  '/:id/stops',
  requirePermission('loads:edit'),
  validateBody(addStopSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof addStopSchema>;
    const load = await getLoadForRequest(req);
    if (!EDITABLE_STATUSES.includes(load.status as string)) {
      throw conflict(`Cannot add stops to a load in status '${load.status}'`);
    }
    const inserted = await queryOne<{ id: string }>(
      `INSERT INTO load_stops (organization_id, load_id, stop_type, sequence, name, address, appointment_at, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [
        req.user!.organization_id,
        load.id,
        body.stop_type,
        body.sequence,
        body.name ?? null,
        JSON.stringify({ city: body.city, state: body.state }),
        body.appointment_at ?? null,
        body.notes ?? null,
      ],
    );
    await auditLoad(req, 'load.stop_added', load.id, {
      stop_type: body.stop_type,
      sequence: body.sequence,
    });
    res.status(201).json({ data: { id: inserted!.id } });
  },
);

// --- Duplicates and history ---

loadsRouter.get(
  '/:id/duplicates',
  requirePermission('loads:view'),
  async (req: Request, res: Response) => {
    const load = await getLoadForRequest(req);
    if (!load.load_number) {
      res.status(200).json({ data: [] });
      return;
    }
    const rows = await query<Record<string, unknown>>(
      `SELECT ${LOAD_COLUMNS} ${LOAD_FROM}
       WHERE l.organization_id = $1 AND l.load_number = $2 AND l.id <> $3 AND l.deleted_at IS NULL
       ORDER BY l.created_at DESC`,
      [req.user!.organization_id, load.load_number, load.id],
    );
    res.status(200).json({ data: rows });
  },
);

loadsRouter.get(
  '/:id/activity',
  requirePermission('loads:view'),
  async (req: Request, res: Response) => {
    const load = await getLoadForRequest(req);
    const { page, perPage, offset } = pagination(req);
    const entries = await query<Record<string, unknown>>(
      `SELECT id, actor_type, actor_id, action, details, created_at
       FROM audit_logs
       WHERE organization_id = $1 AND subject_type = 'load' AND subject_id = $2
       ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
      [req.user!.organization_id, load.id, perPage, offset],
    );
    const approvals = await query<Record<string, unknown>>(
      `SELECT id, status, decision, decided_by, decided_at, created_at
       FROM approvals WHERE organization_id = $1 AND subject_type = 'load_draft' AND subject_id = $2
       ORDER BY created_at DESC`,
      [req.user!.organization_id, load.id],
    );
    res.status(200).json({
      data: {
        audit: entries,
        approvals,
        pagination: { page, per_page: perPage, total: entries.length },
      },
    });
  },
);

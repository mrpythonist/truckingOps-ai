import { query, queryOne } from '../db';
import { conflict, notFound } from '../errors';
import {
  DEFAULT_DISPATCH_SCORING,
  equipmentCompatible,
  recommendForLoad,
  type DispatchScoringProfile,
  type RecommendationResult,
} from './dispatchService';

/* ------------------------------------------------------------------ */
/* v1.3.0 Advanced Dispatch Operations                                 */
/* ------------------------------------------------------------------ */

/**
 * Configurable dispatch optimization (per-organization scoring
 * profile) and operational conflict detection. The profile only
 * changes ranking knobs — availability rules (active driver, valid
 * CDL/medical, no overlapping live load) are unchanged. Conflicts
 * are detected from real rows and recorded open until a human
 * resolves them; a scan never duplicates an open conflict.
 */

export interface DispatchProfileRow extends DispatchScoringProfile {
  organization_id: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  /** True when no profile row exists and the defaults are in effect. */
  is_default: boolean;
}

const PROFILE_COLUMNS =
  'organization_id, live_load_penalty, no_trailer_penalty, unknown_trailer_penalty, max_live_loads_per_driver, require_trailer, max_recommendations, updated_by, created_at, updated_at';

export async function getDispatchProfile(organizationId: string): Promise<DispatchProfileRow> {
  const row = await queryOne<DispatchProfileRow>(
    `SELECT ${PROFILE_COLUMNS} FROM dispatch_profiles WHERE organization_id = $1`,
    [organizationId],
  );
  if (row) return { ...row, is_default: false };
  return {
    organization_id: organizationId,
    ...DEFAULT_DISPATCH_SCORING,
    updated_by: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    is_default: true,
  };
}

export async function updateDispatchProfile(
  organizationId: string,
  userId: string,
  input: Partial<DispatchScoringProfile>,
): Promise<DispatchProfileRow> {
  const current = await getDispatchProfile(organizationId);
  const merged: DispatchScoringProfile = {
    live_load_penalty: input.live_load_penalty ?? current.live_load_penalty,
    no_trailer_penalty: input.no_trailer_penalty ?? current.no_trailer_penalty,
    unknown_trailer_penalty: input.unknown_trailer_penalty ?? current.unknown_trailer_penalty,
    max_live_loads_per_driver:
      input.max_live_loads_per_driver ?? current.max_live_loads_per_driver,
    require_trailer: input.require_trailer ?? current.require_trailer,
    max_recommendations: input.max_recommendations ?? current.max_recommendations,
  };
  const row = await queryOne<DispatchProfileRow>(
    `INSERT INTO dispatch_profiles
       (organization_id, live_load_penalty, no_trailer_penalty, unknown_trailer_penalty,
        max_live_loads_per_driver, require_trailer, max_recommendations, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (organization_id)
     DO UPDATE SET live_load_penalty = EXCLUDED.live_load_penalty,
                   no_trailer_penalty = EXCLUDED.no_trailer_penalty,
                   unknown_trailer_penalty = EXCLUDED.unknown_trailer_penalty,
                   max_live_loads_per_driver = EXCLUDED.max_live_loads_per_driver,
                   require_trailer = EXCLUDED.require_trailer,
                   max_recommendations = EXCLUDED.max_recommendations,
                   updated_by = EXCLUDED.updated_by,
                   updated_at = now()
     RETURNING ${PROFILE_COLUMNS}`,
    [
      organizationId,
      merged.live_load_penalty,
      merged.no_trailer_penalty,
      merged.unknown_trailer_penalty,
      merged.max_live_loads_per_driver,
      merged.require_trailer,
      merged.max_recommendations,
      userId,
    ],
  );
  return { ...row!, is_default: false };
}

/** Recommendations ranked under the organization's own profile. */
export async function getAdvancedRecommendations(
  organizationId: string,
  loadId: string,
): Promise<RecommendationResult & { profile: DispatchProfileRow }> {
  const profile = await getDispatchProfile(organizationId);
  const recs = await recommendForLoad(organizationId, loadId, profile);
  return { ...recs, profile };
}

export interface DispatchConflictRow {
  id: string;
  organization_id: string;
  load_id: string | null;
  driver_id: string | null;
  truck_id: string | null;
  conflict_type: 'schedule_overlap' | 'expired_document' | 'equipment_mismatch' | 'over_assignment';
  details: Record<string, unknown>;
  status: 'open' | 'resolved';
  detected_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  created_at: string;
  updated_at: string;
}

const CONFLICT_COLUMNS =
  'id, organization_id, load_id, driver_id, truck_id, conflict_type, details, status, detected_at, resolved_at, resolved_by, created_at, updated_at';

const LIVE = ['dispatched', 'picked_up', 'in_transit'];

async function insertConflictIfNew(
  organizationId: string,
  input: {
    load_id: string | null;
    driver_id: string | null;
    truck_id: string | null;
    conflict_type: DispatchConflictRow['conflict_type'];
    details: Record<string, unknown>;
  },
): Promise<boolean> {
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM dispatch_conflicts
     WHERE organization_id = $1 AND status = 'open' AND conflict_type = $2
       AND load_id IS NOT DISTINCT FROM $3
       AND driver_id IS NOT DISTINCT FROM $4
       AND truck_id IS NOT DISTINCT FROM $5`,
    [organizationId, input.conflict_type, input.load_id, input.driver_id, input.truck_id],
  );
  if (existing) return false;
  await query(
    `INSERT INTO dispatch_conflicts
       (organization_id, load_id, driver_id, truck_id, conflict_type, details)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      organizationId,
      input.load_id,
      input.driver_id,
      input.truck_id,
      input.conflict_type,
      JSON.stringify(input.details),
    ],
  );
  return true;
}

/**
 * Scan live operations for conflicts. Every finding comes from a real
 * row: overlapping live loads for the same driver/truck, a driver on
 * a live load whose CDL or medical certificate has expired, a
 * driver/truck carrying more live loads than the profile allows, or
 * a live load whose trailer cannot carry its equipment type.
 */
export async function scanConflicts(
  organizationId: string,
): Promise<{ created: number; open: DispatchConflictRow[] }> {
  const profile = await getDispatchProfile(organizationId);
  let created = 0;

  // 1. Schedule overlaps: pairs of live loads for the same driver or truck.
  const overlaps = await query<{
    load_a: string;
    load_b: string;
    load_b_number: string;
    driver_id: string | null;
    truck_id: string | null;
    overlap_start: string;
    overlap_end: string;
  }>(
    `SELECT a.id AS load_a, b.id AS load_b, b.load_number AS load_b_number,
            a.driver_id, a.truck_id,
            GREATEST(a.pickup_date, b.pickup_date) AS overlap_start,
            LEAST(a.delivery_date, b.delivery_date) AS overlap_end
     FROM loads a JOIN loads b
       ON b.organization_id = a.organization_id
       AND b.id > a.id
       AND b.status = ANY($2::text[]) AND a.status = ANY($2::text[])
       AND b.deleted_at IS NULL AND a.deleted_at IS NULL
       AND (b.driver_id IS NOT NULL AND b.driver_id = a.driver_id
            OR b.truck_id IS NOT NULL AND b.truck_id = a.truck_id)
       AND a.pickup_date IS NOT NULL AND a.delivery_date IS NOT NULL
       AND b.pickup_date IS NOT NULL AND b.delivery_date IS NOT NULL
       AND a.pickup_date < b.delivery_date AND b.pickup_date < a.delivery_date
     WHERE a.organization_id = $1`,
    [organizationId, LIVE],
  );
  for (const o of overlaps) {
    const ok = await insertConflictIfNew(organizationId, {
      load_id: o.load_a,
      driver_id: o.driver_id,
      truck_id: o.truck_id,
      conflict_type: 'schedule_overlap',
      details: {
        other_load_id: o.load_b,
        other_load_number: o.load_b_number,
        overlap_start: o.overlap_start,
        overlap_end: o.overlap_end,
      },
    });
    if (ok) created += 1;
  }

  // 2. Expired documents on drivers carrying live loads.
  const expired = await query<{
    load_id: string;
    driver_id: string;
    cdl_expiry: string | Date | null;
    medical_cert_expiry: string | Date | null;
  }>(
    `SELECT DISTINCT l.id AS load_id, d.id AS driver_id, d.cdl_expiry, d.medical_cert_expiry
     FROM loads l JOIN drivers d ON d.id = l.driver_id
     WHERE l.organization_id = $1 AND l.status = ANY($2::text[]) AND l.deleted_at IS NULL
       AND d.deleted_at IS NULL
       AND (d.cdl_expiry < CURRENT_DATE OR d.medical_cert_expiry < CURRENT_DATE)`,
    [organizationId, LIVE],
  );
  for (const e of expired) {
    // pg returns DATE columns as JS Date objects; normalize before
    // comparing (see dispatchService.dateString — a Date compared to a
    // string coerces to NaN and the check silently never fires).
    const toDay = (v: string | Date | null): string | null =>
      v === null || v === undefined
        ? null
        : v instanceof Date
          ? v.toISOString().slice(0, 10)
          : v.slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    const which: string[] = [];
    const cdl = toDay(e.cdl_expiry);
    const medical = toDay(e.medical_cert_expiry);
    if (cdl && cdl < today) which.push('cdl');
    if (medical && medical < today) which.push('medical_certificate');
    const ok = await insertConflictIfNew(organizationId, {
      load_id: e.load_id,
      driver_id: e.driver_id,
      truck_id: null,
      conflict_type: 'expired_document',
      details: { expired: which, cdl_expiry: e.cdl_expiry, medical_cert_expiry: e.medical_cert_expiry },
    });
    if (ok) created += 1;
  }

  // 3. Over-assignment: more live loads than the profile allows.
  const overDrivers = await query<{ driver_id: string; live_count: string }>(
    `SELECT driver_id, COUNT(*) AS live_count FROM loads
     WHERE organization_id = $1 AND status = ANY($2::text[]) AND deleted_at IS NULL
       AND driver_id IS NOT NULL
     GROUP BY driver_id HAVING COUNT(*) > $3`,
    [organizationId, LIVE, profile.max_live_loads_per_driver],
  );
  for (const o of overDrivers) {
    const ok = await insertConflictIfNew(organizationId, {
      load_id: null,
      driver_id: o.driver_id,
      truck_id: null,
      conflict_type: 'over_assignment',
      details: {
        live_load_count: Number(o.live_count),
        max_live_loads_per_driver: profile.max_live_loads_per_driver,
      },
    });
    if (ok) created += 1;
  }
  const overTrucks = await query<{ truck_id: string; live_count: string }>(
    `SELECT truck_id, COUNT(*) AS live_count FROM loads
     WHERE organization_id = $1 AND status = ANY($2::text[]) AND deleted_at IS NULL
       AND truck_id IS NOT NULL
     GROUP BY truck_id HAVING COUNT(*) > $3`,
    [organizationId, LIVE, profile.max_live_loads_per_driver],
  );
  for (const o of overTrucks) {
    const ok = await insertConflictIfNew(organizationId, {
      load_id: null,
      driver_id: null,
      truck_id: o.truck_id,
      conflict_type: 'over_assignment',
      details: {
        live_load_count: Number(o.live_count),
        max_live_loads_per_driver: profile.max_live_loads_per_driver,
      },
    });
    if (ok) created += 1;
  }

  // 4. Equipment mismatch on live loads (both sides known, incompatible).
  const mismatches = await query<{
    load_id: string;
    trailer_id: string;
    equipment_type: string | null;
    trailer_type: string | null;
    trailer_unit: string;
  }>(
    `SELECT l.id AS load_id, t.id AS trailer_id, l.equipment_type, t.trailer_type, t.unit_number AS trailer_unit
     FROM loads l JOIN trailers t ON t.id = l.trailer_id
     WHERE l.organization_id = $1 AND l.status = ANY($2::text[]) AND l.deleted_at IS NULL
       AND l.equipment_type IS NOT NULL AND t.trailer_type IS NOT NULL`,
    [organizationId, LIVE],
  );
  for (const m of mismatches) {
    if (!equipmentCompatible(m.equipment_type, m.trailer_type)) {
      const ok = await insertConflictIfNew(organizationId, {
        load_id: m.load_id,
        driver_id: null,
        truck_id: null,
        conflict_type: 'equipment_mismatch',
        details: {
          equipment_type: m.equipment_type,
          trailer_type: m.trailer_type,
          trailer_id: m.trailer_id,
          trailer_unit: m.trailer_unit,
        },
      });
      if (ok) created += 1;
    }
  }

  const open = await listConflicts(organizationId, 'open');
  return { created, open };
}

export async function listConflicts(
  organizationId: string,
  status?: 'open' | 'resolved',
): Promise<DispatchConflictRow[]> {
  if (status) {
    return query<DispatchConflictRow>(
      `SELECT ${CONFLICT_COLUMNS} FROM dispatch_conflicts
       WHERE organization_id = $1 AND status = $2 ORDER BY detected_at DESC`,
      [organizationId, status],
    );
  }
  return query<DispatchConflictRow>(
    `SELECT ${CONFLICT_COLUMNS} FROM dispatch_conflicts
     WHERE organization_id = $1 ORDER BY detected_at DESC`,
    [organizationId],
  );
}

export async function resolveConflict(
  organizationId: string,
  conflictId: string,
  userId: string,
): Promise<DispatchConflictRow> {
  const row = await queryOne<DispatchConflictRow>(
    `SELECT ${CONFLICT_COLUMNS} FROM dispatch_conflicts WHERE id = $1 AND organization_id = $2`,
    [conflictId, organizationId],
  );
  if (!row) throw notFound('Dispatch conflict not found');
  if (row.status === 'resolved') {
    throw conflict('This conflict is already resolved');
  }
  return (await queryOne<DispatchConflictRow>(
    `UPDATE dispatch_conflicts
     SET status = 'resolved', resolved_at = now(), resolved_by = $3, updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING ${CONFLICT_COLUMNS}`,
    [conflictId, organizationId, userId],
  )) as DispatchConflictRow;
}

import type { PoolClient } from 'pg';
import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound } from '../errors';
import { audit } from './auditService';

/**
 * Dispatch Coordination Agent (v0.7.2): driver/truck availability,
 * equipment compatibility, schedule conflict detection, load
 * assignment recommendations, dispatch instruction preparation,
 * approval-based dispatch, assignment history.
 *
 * Rules (mirrored in apps/agents/dispatch_agent/recommend.py):
 * - A driver is available only when status is 'active', the CDL is
 *   not expired, and the medical certificate is not expired. A driver
 *   with an overlapping live load is excluded, never silently double-
 *   booked. A truck is available only when status is 'active' and it
 *   has no overlapping live load. A trailer is available only when
 *   status is 'active'.
 * - Equipment compatibility is checked only when both sides are
 *   known: load.equipment_type against trailer.trailer_type (dry van /
 *   reefer / flatbed / step deck, case-insensitive, 'van' matches
 *   'dry van'). A mismatch excludes the combination. An unknown side
 *   is compatible with a -10 score penalty and a reason note.
 * - A schedule conflict is an overlap of the load's pickup→delivery
 *   window with another live load's window for the same driver or
 *   truck. Loads without dates cannot be overlap-checked; the
 *   recommendation says so instead of pretending otherwise.
 * - The score is a deterministic ranking aid (100 base; -10 per live
 *   load the driver/truck already carries in the window's week; -10
 *   unknown trailer type), never a decision. Excluded candidates are
 *   returned with their reasons, so a human can see why.
 * - NO dispatch executes without a human approval in the Approval
 *   Center: `applyDispatchApproval` runs inside the approval decision
 *   transaction (see routes/v1/approvals.ts). It moves the load to
 *   'dispatched' and sets its driver/truck/trailer only when the load
 *   is 'approved'; otherwise the whole decision rolls back and the
 *   approval stays pending. There is no other path to 'dispatched'
 *   from an assignment.
 */

export const LIVE_LOAD_STATUSES = ['dispatched', 'picked_up', 'in_transit'];

export interface DispatchAssignmentRow {
  id: string;
  organization_id: string;
  load_id: string;
  driver_id: string | null;
  truck_id: string | null;
  trailer_id: string | null;
  status: string;
  recommended_by: string;
  score: number;
  reasons: Array<{ code: string; message: string }>;
  instructions: string | null;
  approval_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface Recommendation {
  driver_id: string;
  driver_name: string;
  truck_id: string;
  truck_unit: string;
  trailer_id: string | null;
  trailer_unit: string | null;
  score: number;
  /** How the score was built (v1.3.0): base minus the two penalty parts. */
  score_breakdown: { base: number; workload_penalty: number; equipment_penalty: number };
  reasons: Array<{ code: string; message: string }>;
}

/**
 * Dispatch scoring knobs (v1.3.0, dispatch_profiles). Defaults are the
 * v0.7.2 values, so callers that pass no profile get identical scores.
 */
export interface DispatchScoringProfile {
  live_load_penalty: number;
  no_trailer_penalty: number;
  unknown_trailer_penalty: number;
  max_live_loads_per_driver: number;
  require_trailer: boolean;
  max_recommendations: number;
}

export const DEFAULT_DISPATCH_SCORING: DispatchScoringProfile = {
  live_load_penalty: 10,
  no_trailer_penalty: 10,
  unknown_trailer_penalty: 10,
  max_live_loads_per_driver: 3,
  require_trailer: false,
  max_recommendations: 5,
};

export interface RecommendationResult {
  load_id: string;
  load_number: string;
  window: { pickup_at: string | null; delivery_at: string | null };
  recommendations: Recommendation[];
  excluded: Array<{
    kind: 'driver' | 'truck' | 'trailer' | 'combination';
    id: string;
    name: string;
    reasons: Array<{ code: string; message: string }>;
  }>;
}

interface DriverRow {
  id: string;
  first_name: string;
  last_name: string;
  status: string;
  cdl_expiry: Date | string | null;
  medical_cert_expiry: Date | string | null;
}

interface TruckRow {
  id: string;
  unit_number: string;
  status: string;
}

interface TrailerRow {
  id: string;
  unit_number: string;
  trailer_type: string | null;
  status: string;
}

function normalizeEquipment(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (v === 'van' || v === 'dry van' || v === 'dry-van') return 'dry van';
  if (v === 'reefer' || v === 'refrigerated') return 'reefer';
  if (v === 'flatbed' || v === 'flat bed') return 'flatbed';
  if (v === 'step deck' || v === 'stepdeck' || v === 'step-deck') return 'step deck';
  return v;
}

/** True when the trailer type can carry the load's equipment. */
export function equipmentCompatible(
  loadEquipment: string | null,
  trailerType: string | null,
): boolean {
  const load = normalizeEquipment(loadEquipment);
  const trailer = normalizeEquipment(trailerType);
  if (!load || !trailer || load === 'other' || trailer === 'other') return true;
  return load === trailer;
}

function windowsOverlap(
  aStart: Date | null,
  aEnd: Date | null,
  bStart: Date | null,
  bEnd: Date | null,
): boolean {
  if (!aStart || !aEnd || !bStart || !bEnd) return false;
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}

async function getLoad(
  organizationId: string,
  loadId: string,
): Promise<{
  id: string;
  load_number: string;
  status: string;
  equipment_type: string | null;
  pickup_date: string | null;
  delivery_date: string | null;
}> {
  const load = await queryOne<{
    id: string;
    load_number: string;
    status: string;
    equipment_type: string | null;
    pickup_date: string | null;
    delivery_date: string | null;
  }>(
    `SELECT id, load_number, status, equipment_type, pickup_date, delivery_date
     FROM loads WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [loadId, organizationId],
  );
  if (!load) throw notFound('Load not found');
  return load;
}

async function recordEvent(
  organizationId: string,
  assignmentId: string,
  eventType: string,
  actorType: string,
  actorId: string | null,
  detail: Record<string, unknown>,
  client?: PoolClient,
): Promise<void> {
  const sql = `INSERT INTO dispatch_assignment_events
     (organization_id, assignment_id, event_type, actor_type, actor_id, detail)
     VALUES ($1, $2, $3, $4, $5, $6)`;
  const params = [
    organizationId,
    assignmentId,
    eventType,
    actorType,
    actorId,
    JSON.stringify(detail),
  ];
  if (client) {
    await client.query(sql, params);
  } else {
    await query(sql, params as never[]);
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * pg returns DATE columns as JS Date objects (midnight UTC), not
 * strings. Comparing a Date to an ISO date string coerces to NaN and
 * the check silently never fires — normalize to 'YYYY-MM-DD' first.
 */
function dateString(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    // pg parses DATE columns as local-midnight Dates; toISOString() is UTC
    // and shifts the day back in timezones east of UTC. Format from local
    // parts so the calendar date round-trips in any timezone.
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return value.slice(0, 10);
}

/**
 * Rank driver/truck/trailer combinations for a load. Excluded
 * candidates are returned with reasons; nothing is hidden.
 */
export async function recommendForLoad(
  organizationId: string,
  loadId: string,
  profile: DispatchScoringProfile = DEFAULT_DISPATCH_SCORING,
): Promise<RecommendationResult> {
  const load = await getLoad(organizationId, loadId);
  if (!['approved', 'dispatched'].includes(load.status)) {
    throw conflict(
      `Load ${load.load_number} is '${load.status}'. Recommendations need an approved load.`,
    );
  }
  const pickup = load.pickup_date ? new Date(load.pickup_date) : null;
  const delivery = load.delivery_date ? new Date(load.delivery_date) : null;

  const drivers = await query<DriverRow>(
    `SELECT id, first_name, last_name, status, cdl_expiry, medical_cert_expiry
     FROM drivers WHERE organization_id = $1 AND deleted_at IS NULL ORDER BY last_name, first_name`,
    [organizationId],
  );
  const trucks = await query<TruckRow>(
    `SELECT id, unit_number, status FROM trucks
     WHERE organization_id = $1 AND deleted_at IS NULL ORDER BY unit_number`,
    [organizationId],
  );
  const trailers = await query<TrailerRow>(
    `SELECT id, unit_number, trailer_type, status FROM trailers
     WHERE organization_id = $1 AND deleted_at IS NULL ORDER BY unit_number`,
    [organizationId],
  );

  // Live loads per driver/truck (for overlap + workload scoring).
  const liveLoads = await query<{
    id: string;
    driver_id: string | null;
    truck_id: string | null;
    pickup_date: string | null;
    delivery_date: string | null;
  }>(
    `SELECT id, driver_id, truck_id, pickup_date, delivery_date FROM loads
     WHERE organization_id = $1 AND status = ANY($2::text[]) AND id <> $3 AND deleted_at IS NULL`,
    [organizationId, LIVE_LOAD_STATUSES, loadId],
  );

  const excluded: RecommendationResult['excluded'] = [];
  const availableDrivers: Array<{ row: DriverRow; liveCount: number }> = [];
  for (const driver of drivers) {
    const reasons: Array<{ code: string; message: string }> = [];
    if (driver.status !== 'active') {
      reasons.push({ code: 'driver_inactive', message: `Driver is '${driver.status}'.` });
    }
    const cdlExpiry = dateString(driver.cdl_expiry);
    if (cdlExpiry && cdlExpiry < today()) {
      reasons.push({ code: 'cdl_expired', message: `CDL expired ${cdlExpiry}.` });
    }
    const medicalExpiry = dateString(driver.medical_cert_expiry);
    if (medicalExpiry && medicalExpiry < today()) {
      reasons.push({
        code: 'medical_cert_expired',
        message: `Medical certificate expired ${medicalExpiry}.`,
      });
    }
    const mine = liveLoads.filter((l) => l.driver_id === driver.id);
    const conflictLoad = mine.find((l) =>
      windowsOverlap(
        pickup,
        delivery,
        l.pickup_date ? new Date(l.pickup_date) : null,
        l.delivery_date ? new Date(l.delivery_date) : null,
      ),
    );
    if (conflictLoad) {
      reasons.push({
        code: 'schedule_conflict',
        message: `Overlaps live load ${conflictLoad.id.slice(0, 8)} in the pickup→delivery window.`,
      });
    }
    if (reasons.length > 0) {
      excluded.push({
        kind: 'driver',
        id: driver.id,
        name: `${driver.first_name} ${driver.last_name}`,
        reasons,
      });
    } else {
      availableDrivers.push({ row: driver, liveCount: mine.length });
    }
  }

  const availableTrucks: Array<{ row: TruckRow; liveCount: number }> = [];
  for (const truck of trucks) {
    const reasons: Array<{ code: string; message: string }> = [];
    if (truck.status !== 'active') {
      reasons.push({ code: 'truck_not_active', message: `Truck is '${truck.status}'.` });
    }
    const mine = liveLoads.filter((l) => l.truck_id === truck.id);
    const conflictLoad = mine.find((l) =>
      windowsOverlap(
        pickup,
        delivery,
        l.pickup_date ? new Date(l.pickup_date) : null,
        l.delivery_date ? new Date(l.delivery_date) : null,
      ),
    );
    if (conflictLoad) {
      reasons.push({
        code: 'schedule_conflict',
        message: `Overlaps live load ${conflictLoad.id.slice(0, 8)} in the pickup→delivery window.`,
      });
    }
    if (reasons.length > 0) {
      excluded.push({ kind: 'truck', id: truck.id, name: truck.unit_number, reasons });
    } else {
      availableTrucks.push({ row: truck, liveCount: mine.length });
    }
  }

  const availableTrailers = trailers.filter((t) => t.status === 'active');
  for (const trailer of trailers.filter((t) => t.status !== 'active')) {
    excluded.push({
      kind: 'trailer',
      id: trailer.id,
      name: trailer.unit_number,
      reasons: [{ code: 'trailer_not_active', message: `Trailer is '${trailer.status}'.` }],
    });
  }

  const loadEquipment = normalizeEquipment(load.equipment_type);
  const recommendations: Recommendation[] = [];
  for (const driver of availableDrivers) {
    for (const truck of availableTrucks) {
      // Prefer a compatible trailer; a load with no equipment need or
      // no trailer on file is dispatched without one.
      const compatible = availableTrailers.filter((t) =>
        equipmentCompatible(load.equipment_type, t.trailer_type),
      );
      const incompatible = availableTrailers.filter(
        (t) => !equipmentCompatible(load.equipment_type, t.trailer_type),
      );
      for (const trailer of incompatible) {
        excluded.push({
          kind: 'combination',
          id: `${driver.row.id}:${truck.row.id}:${trailer.id}`,
          name: `${driver.row.first_name} ${driver.row.last_name} / ${truck.row.unit_number} / ${trailer.unit_number}`,
          reasons: [
            {
              code: 'equipment_mismatch',
              message: `Trailer type '${trailer.trailer_type ?? 'unknown'}' cannot carry '${load.equipment_type ?? 'unknown'}'.`,
            },
          ],
        });
      }
      const choices: Array<TrailerRow | null> = compatible.length > 0 ? compatible : [null];
      // A profile that requires a trailer excludes the combination
      // outright instead of recommending it with a penalty.
      if (choices.length === 1 && choices[0] === null && profile.require_trailer) {
        excluded.push({
          kind: 'combination',
          id: `${driver.row.id}:${truck.row.id}`,
          name: `${driver.row.first_name} ${driver.row.last_name} / ${truck.row.unit_number}`,
          reasons: [
            {
              code: 'no_trailer_required',
              message: `No compatible trailer on file for '${load.equipment_type ?? 'unknown'}', and this organization requires a trailer.`,
            },
          ],
        });
        continue;
      }
      for (const trailer of choices) {
        const reasons: Array<{ code: string; message: string }> = [];
        const liveTotal = driver.liveCount + truck.liveCount;
        const workloadPenalty =
          profile.live_load_penalty *
          Math.min(liveTotal, profile.max_live_loads_per_driver);
        let equipmentPenalty = 0;
        if (liveTotal > 0) {
          reasons.push({
            code: 'existing_workload',
            message: `Driver/truck already carry ${liveTotal} live load(s) (no overlap).`,
          });
        }
        if (!trailer) {
          equipmentPenalty = profile.no_trailer_penalty;
          reasons.push({
            code: 'no_trailer',
            message: loadEquipment
              ? `No compatible trailer on file for '${load.equipment_type}'.`
              : 'No trailer on file; dispatch without one.',
          });
        } else if (!normalizeEquipment(trailer.trailer_type)) {
          equipmentPenalty = profile.unknown_trailer_penalty;
          reasons.push({
            code: 'trailer_type_unknown',
            message: `Trailer ${trailer.unit_number} has no recorded type; compatibility unconfirmed.`,
          });
        }
        if (!pickup || !delivery) {
          reasons.push({
            code: 'window_unknown',
            message:
              'Load has no pickup/delivery dates; overlap could not be checked against dated loads.',
          });
        }
        const score = Math.max(0, 100 - workloadPenalty - equipmentPenalty);
        recommendations.push({
          driver_id: driver.row.id,
          driver_name: `${driver.row.first_name} ${driver.row.last_name}`,
          truck_id: truck.row.id,
          truck_unit: truck.row.unit_number,
          trailer_id: trailer?.id ?? null,
          trailer_unit: trailer?.unit_number ?? null,
          score,
          score_breakdown: {
            base: 100,
            workload_penalty: workloadPenalty,
            equipment_penalty: equipmentPenalty,
          },
          reasons,
        });
      }
    }
  }
  recommendations.sort(
    (a, b) =>
      b.score - a.score ||
      a.driver_name.localeCompare(b.driver_name) ||
      a.truck_unit.localeCompare(b.truck_unit),
  );
  return {
    load_id: load.id,
    load_number: load.load_number,
    window: { pickup_at: load.pickup_date, delivery_at: load.delivery_date },
    recommendations: recommendations.slice(0, profile.max_recommendations),
    excluded,
  };
}

/** Build dispatch instructions for a recommendation (deterministic text). */
export function buildInstructions(input: {
  load_number: string;
  driver_name: string;
  truck_unit: string;
  trailer_unit: string | null;
  pickup_at: string | null;
  delivery_at: string | null;
  equipment_type: string | null;
}): string {
  const lines = [
    `Dispatch ${input.load_number}: driver ${input.driver_name}, truck ${input.truck_unit}${input.trailer_unit ? `, trailer ${input.trailer_unit}` : ''}.`,
    input.equipment_type
      ? `Equipment: ${input.equipment_type}.`
      : 'Equipment: not specified on the load.',
    input.pickup_at ? `Pickup: ${input.pickup_at}.` : 'Pickup: no appointment on the load.',
    input.delivery_at ? `Delivery: ${input.delivery_at}.` : 'Delivery: no appointment on the load.',
    'Confirm pickup and delivery with the broker; report delays immediately. Do not accept load changes from the road — call dispatch.',
  ];
  return lines.join('\n');
}

export async function getAssignment(
  organizationId: string,
  assignmentId: string,
): Promise<DispatchAssignmentRow | null> {
  return queryOne<DispatchAssignmentRow>(
    `SELECT * FROM dispatch_assignments WHERE organization_id = $1 AND id = $2`,
    [organizationId, assignmentId],
  );
}

export async function listAssignments(
  organizationId: string,
  loadId?: string,
): Promise<DispatchAssignmentRow[]> {
  if (loadId) {
    return query<DispatchAssignmentRow>(
      `SELECT * FROM dispatch_assignments WHERE organization_id = $1 AND load_id = $2 ORDER BY created_at DESC`,
      [organizationId, loadId],
    );
  }
  return query<DispatchAssignmentRow>(
    `SELECT * FROM dispatch_assignments WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [organizationId],
  );
}

export async function listAssignmentEvents(
  organizationId: string,
  assignmentId: string,
): Promise<Record<string, unknown>[]> {
  return query<Record<string, unknown>>(
    `SELECT id, event_type, actor_type, actor_id, detail, created_at
     FROM dispatch_assignment_events
     WHERE organization_id = $1 AND assignment_id = $2 ORDER BY created_at`,
    [organizationId, assignmentId],
  );
}

/**
 * Save a recommendation as an assignment (status 'recommended'). The
 * availability checks re-run at creation: a recommendation computed
 * minutes ago is not trusted blindly.
 */
export async function createAssignment(
  organizationId: string,
  userId: string,
  userEmail: string,
  loadId: string,
  input: {
    driver_id: string;
    truck_id: string;
    trailer_id?: string | null;
    recommended_by?: 'dispatch_agent' | 'user';
    instructions?: string | null;
  },
  profile: DispatchScoringProfile = DEFAULT_DISPATCH_SCORING,
): Promise<DispatchAssignmentRow> {
  const load = await getLoad(organizationId, loadId);
  if (!['approved', 'dispatched'].includes(load.status)) {
    throw conflict(
      `Load ${load.load_number} is '${load.status}'. Assignments need an approved load.`,
    );
  }
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM dispatch_assignments
     WHERE organization_id = $1 AND load_id = $2
       AND status IN ('recommended', 'pending_approval', 'approved', 'dispatched')`,
    [organizationId, loadId],
  );
  if (existing) {
    throw conflict(
      'This load already has a live dispatch assignment. Cancel it before creating another.',
    );
  }
  // Re-run the recommendation checks for exactly this combination,
  // under the organization's scoring profile when one is supplied.
  const recs = await recommendForLoad(organizationId, loadId, profile);
  const match = recs.recommendations.find(
    (r) =>
      r.driver_id === input.driver_id &&
      r.truck_id === input.truck_id &&
      (r.trailer_id ?? null) === (input.trailer_id ?? null),
  );
  if (!match) {
    const blocked = recs.excluded.find(
      (e) =>
        e.id === input.driver_id ||
        e.id === input.truck_id ||
        (input.trailer_id && e.id.endsWith(`:${input.trailer_id}`)),
    );
    throw conflict(
      blocked
        ? `This combination is not available: ${blocked.reasons.map((r) => r.message).join(' ')}`
        : 'This driver/truck/trailer combination is not in the current recommendations.',
    );
  }
  const instructions =
    input.instructions ??
    buildInstructions({
      load_number: load.load_number,
      driver_name: match.driver_name,
      truck_unit: match.truck_unit,
      trailer_unit: match.trailer_unit,
      pickup_at: load.pickup_date,
      delivery_at: load.delivery_date,
      equipment_type: load.equipment_type,
    });
  const row = await withTransaction(async (tx) => {
    const inserted = await tx.query<DispatchAssignmentRow>(
      `INSERT INTO dispatch_assignments
         (organization_id, load_id, driver_id, truck_id, trailer_id, status,
          recommended_by, score, reasons, instructions, requested_by)
       VALUES ($1, $2, $3, $4, $5, 'recommended', $6, $7, $8, $9, $10) RETURNING *`,
      [
        organizationId,
        loadId,
        input.driver_id,
        input.truck_id,
        input.trailer_id ?? null,
        input.recommended_by ?? 'user',
        match.score,
        JSON.stringify(match.reasons),
        instructions,
        userId,
      ],
    );
    await recordEvent(
      organizationId,
      inserted.rows[0].id,
      'recommended',
      'user',
      userId,
      { score: match.score, recommended_by: input.recommended_by ?? 'user', user_email: userEmail },
      tx,
    );
    return inserted.rows[0];
  });
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'dispatch.recommended',
    subject_type: 'dispatch_assignment',
    subject_id: row.id,
    details: {
      load_id: loadId,
      driver_id: input.driver_id,
      truck_id: input.truck_id,
      score: match.score,
    },
  });
  return row;
}

export async function cancelAssignment(
  organizationId: string,
  userId: string,
  assignmentId: string,
): Promise<DispatchAssignmentRow> {
  const assignment = await getAssignment(organizationId, assignmentId);
  if (!assignment) throw notFound('Dispatch assignment not found');
  if (!['recommended', 'pending_approval'].includes(assignment.status)) {
    throw conflict(`Assignment is '${assignment.status}' and cannot be cancelled.`);
  }
  const updated = await queryOne<DispatchAssignmentRow>(
    `UPDATE dispatch_assignments SET status = 'cancelled', updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING *`,
    [assignmentId, organizationId],
  );
  await recordEvent(organizationId, assignmentId, 'cancelled', 'user', userId, {});
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'dispatch.cancelled',
    subject_type: 'dispatch_assignment',
    subject_id: assignmentId,
    details: { load_id: assignment.load_id },
  });
  return updated!;
}

/**
 * Create the approval-center row for an assignment. The assignment
 * moves to 'pending_approval' in the same transaction as the approval
 * row, so a request can never leave an orphan approval.
 */
export async function requestDispatchApproval(
  organizationId: string,
  userId: string,
  userEmail: string,
  assignmentId: string,
): Promise<{ assignment: DispatchAssignmentRow; approval_id: string }> {
  const assignment = await getAssignment(organizationId, assignmentId);
  if (!assignment) throw notFound('Dispatch assignment not found');
  if (assignment.status !== 'recommended') {
    throw conflict(
      `Assignment is '${assignment.status}'. Only a recommended assignment can be sent for approval.`,
    );
  }
  if (assignment.approval_id) {
    const pending = await queryOne<{ status: string }>(
      `SELECT status FROM approvals WHERE id = $1 AND organization_id = $2`,
      [assignment.approval_id, organizationId],
    );
    if (pending?.status === 'pending') {
      throw conflict('This assignment already has a pending approval.');
    }
  }
  const load = await getLoad(organizationId, assignment.load_id);
  const driver = await queryOne<{ first_name: string; last_name: string }>(
    `SELECT first_name, last_name FROM drivers WHERE id = $1 AND organization_id = $2`,
    [assignment.driver_id, organizationId],
  );
  const truck = await queryOne<{ unit_number: string }>(
    `SELECT unit_number FROM trucks WHERE id = $1 AND organization_id = $2`,
    [assignment.truck_id, organizationId],
  );
  const result = await withTransaction(async (tx) => {
    const approval = await tx.query<{ id: string }>(
      `INSERT INTO approvals
         (organization_id, subject_type, subject_id, workflow_execution_id,
          agent_execution_id, requested_by, payload, payload_version, status)
       VALUES ($1, 'dispatch_assignment', $2, NULL, NULL, $3, $4, 1, 'pending')
       RETURNING id`,
      [
        organizationId,
        assignmentId,
        userEmail,
        JSON.stringify({
          assignment_id: assignmentId,
          load_id: assignment.load_id,
          load_number: load.load_number,
          driver_id: assignment.driver_id,
          driver_name: driver ? `${driver.first_name} ${driver.last_name}` : null,
          truck_id: assignment.truck_id,
          truck_unit: truck?.unit_number ?? null,
          trailer_id: assignment.trailer_id,
          score: assignment.score,
          instructions: assignment.instructions,
        }),
      ],
    );
    const updated = await tx.query<DispatchAssignmentRow>(
      `UPDATE dispatch_assignments
       SET status = 'pending_approval', approval_id = $3, updated_at = now()
       WHERE id = $1 AND organization_id = $2 RETURNING *`,
      [assignmentId, organizationId, approval.rows[0].id],
    );
    await recordEvent(
      organizationId,
      assignmentId,
      'approval_requested',
      'user',
      userId,
      { approval_id: approval.rows[0].id },
      tx,
    );
    return { assignment: updated.rows[0], approval_id: approval.rows[0].id as string };
  });
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'dispatch.approval_requested',
    subject_type: 'dispatch_assignment',
    subject_id: assignmentId,
    details: { approval_id: result.approval_id, load_id: assignment.load_id },
  });
  return result;
}

/**
 * Apply an approved dispatch — called from the approval decide
 * transaction (routes/v1/approvals.ts). The load must be 'approved':
 * anything else rolls the whole decision back, so an approval can
 * never dispatch a load that is not ready. Sets the load's
 * driver/truck/trailer and moves it to 'dispatched' in the same
 * transaction as the approval decision.
 */
export async function applyDispatchApproval(
  client: PoolClient,
  organizationId: string,
  userId: string,
  assignmentId: string,
): Promise<void> {
  const found = await client.query<DispatchAssignmentRow>(
    `SELECT * FROM dispatch_assignments WHERE id = $1 AND organization_id = $2`,
    [assignmentId, organizationId],
  );
  const assignment = found.rows[0];
  if (!assignment) throw notFound('Dispatch assignment not found');
  if (assignment.status !== 'pending_approval') {
    throw conflict(`Dispatch assignment is '${assignment.status}', not pending_approval.`);
  }
  const load = await client.query<{ status: string; load_number: string }>(
    `SELECT status, load_number FROM loads WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [assignment.load_id, organizationId],
  );
  if (load.rows.length === 0) throw notFound('Load not found');
  if (load.rows[0].status !== 'approved') {
    throw conflict(
      `Load ${load.rows[0].load_number} is '${load.rows[0].status}', not approved. Dispatch cannot execute; the approval stays pending.`,
    );
  }
  await client.query(
    `UPDATE dispatch_assignments
     SET status = 'dispatched', decided_by = $3, decided_at = now(), dispatched_at = now(), updated_at = now()
     WHERE id = $1 AND organization_id = $2`,
    [assignmentId, organizationId, userId],
  );
  await client.query(
    `UPDATE loads
     SET driver_id = $3, truck_id = $4, trailer_id = $5, status = 'dispatched', updated_at = now()
     WHERE id = $1 AND organization_id = $2`,
    [
      assignment.load_id,
      organizationId,
      assignment.driver_id,
      assignment.truck_id,
      assignment.trailer_id,
    ],
  );
  await recordEvent(
    organizationId,
    assignmentId,
    'dispatched',
    'user',
    userId,
    { load_id: assignment.load_id },
    client,
  );
}

/** Mark an assignment rejected — called from the approval decide transaction. */
export async function applyDispatchRejection(
  client: PoolClient,
  organizationId: string,
  userId: string,
  assignmentId: string,
): Promise<void> {
  const found = await client.query<DispatchAssignmentRow>(
    `SELECT * FROM dispatch_assignments WHERE id = $1 AND organization_id = $2`,
    [assignmentId, organizationId],
  );
  const assignment = found.rows[0];
  if (!assignment || assignment.status !== 'pending_approval') return;
  await client.query(
    `UPDATE dispatch_assignments
     SET status = 'rejected', decided_by = $3, decided_at = now(), updated_at = now()
     WHERE id = $1 AND organization_id = $2`,
    [assignmentId, organizationId, userId],
  );
  await recordEvent(organizationId, assignmentId, 'rejected', 'user', userId, {}, client);
}

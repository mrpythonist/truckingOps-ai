import { query, queryOne, withTransaction } from '../db';
import { ApiError, conflict, notFound } from '../errors';
import { audit } from './auditService';

/**
 * Load Tracking Agent (v0.7.1): pickup/transit/delivery monitoring,
 * missing check-in detection, delay detection, exception alerts, ETA
 * handling from available data only, tracking history.
 *
 * Rules (mirrored in apps/agents/load_tracking/detection.py):
 * - A "check-in" here is a fresh location update from the linked
 *   provider vehicle. A GPS ping is not a driver check-in and is never
 *   presented as one; the alert says "no location update", not
 *   "driver did not check in".
 * - MISSING_CHECKIN_MINUTES (60): no location update for a load in
 *   picked_up/in_transit for longer than this opens a
 *   `missing_checkin` alert.
 * - ETA_STALE_MINUTES (30): a provider ETA is usable only while the
 *   last position is fresher than this. A stale provider ETA never
 *   fires a delay alert; it opens an `eta_stale` alert instead. A
 *   manual ETA (set by a dispatcher) is trusted until the load is
 *   delivered — a human set it, and the human owns it.
 * - DELAY_GRACE_MINUTES (30): a usable ETA that passed more than this
 *   long ago, with the load not delivered, opens a `delay` alert.
 * - An ETA is NEVER invented: with no provider or manual ETA,
 *   eta_at is null and eta_source is 'none'. No ETA is computed from
 *   stale or missing data.
 * - Alerts are deduplicated: one open alert per (load, type). A
 *   re-evaluation updates the existing open alert's message, never
 *   creates a second one. Resolved alerts stay in history.
 */

export const MISSING_CHECKIN_MINUTES = 60;
export const ETA_STALE_MINUTES = 30;
export const DELAY_GRACE_MINUTES = 30;

export const MONITORING_LOAD_STATUSES = ['dispatched', 'picked_up', 'in_transit'];

export interface LoadTrackingRow {
  id: string;
  organization_id: string;
  load_id: string;
  vehicle_external_id: string;
  connection_id: string | null;
  status: string;
  last_latitude: number | null;
  last_longitude: number | null;
  last_position_at: string | null;
  last_check_in_at: string | null;
  eta_at: string | null;
  eta_source: 'none' | 'provider' | 'manual';
  eta_stale: boolean;
  delay_minutes: number | null;
  created_at: string;
  updated_at: string;
}

export interface TrackingAlertRow {
  id: string;
  organization_id: string;
  load_id: string;
  type: string;
  severity: string;
  message: string;
  status: string;
  source: string;
  created_at: string;
  updated_at: string;
}

export interface LatestPosition {
  id: string;
  connection_id: string;
  vehicle_external_id: string;
  vehicle_name: string | null;
  latitude: number;
  longitude: number;
  speed_mph: number | null;
  heading_degrees: number | null;
  recorded_at: string;
  raw: Record<string, unknown>;
}

async function getLoad(
  organizationId: string,
  loadId: string,
): Promise<{ id: string; load_number: string; status: string }> {
  const load = await queryOne<{ id: string; load_number: string; status: string }>(
    `SELECT id, load_number, status FROM loads WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [loadId, organizationId],
  );
  if (!load) throw notFound('Load not found');
  return load;
}

export async function getLoadTracking(
  organizationId: string,
  loadId: string,
): Promise<LoadTrackingRow | null> {
  return queryOne<LoadTrackingRow>(
    `SELECT * FROM load_tracking WHERE organization_id = $1 AND load_id = $2`,
    [organizationId, loadId],
  );
}

export async function getLatestPosition(
  organizationId: string,
  vehicleExternalId: string,
): Promise<LatestPosition | null> {
  return queryOne<LatestPosition>(
    `SELECT p.id, p.connection_id, p.vehicle_external_id, p.vehicle_name,
            p.latitude, p.longitude, p.speed_mph, p.heading_degrees,
            p.recorded_at, p.raw
     FROM tracking_positions p
     WHERE p.organization_id = $1 AND p.vehicle_external_id = $2
     ORDER BY p.recorded_at DESC LIMIT 1`,
    [organizationId, vehicleExternalId],
  );
}

/**
 * Link a load to a provider vehicle. The vehicle must have at least
 * one stored position for this organization — linking to a vehicle
 * with no tracking data would pretend monitoring exists where it does
 * not. Re-linking replaces the vehicle and clears the ETA (a new
 * vehicle's ETA is unknown until data arrives).
 */
export async function linkVehicle(
  organizationId: string,
  userId: string,
  loadId: string,
  vehicleExternalId: string,
): Promise<LoadTrackingRow> {
  const load = await getLoad(organizationId, loadId);
  if (!MONITORING_LOAD_STATUSES.includes(load.status) && load.status !== 'approved') {
    throw conflict(
      `Load ${load.load_number} is '${load.status}'. Tracking can be linked once a load is approved or dispatched.`,
    );
  }
  const position = await getLatestPosition(organizationId, vehicleExternalId);
  if (!position) {
    throw conflict(
      `No tracking data exists for vehicle '${vehicleExternalId}'. Sync a tracking connection first — a load cannot be monitored with no data.`,
    );
  }
  const row = await withTransaction(async (tx) => {
    const existing = await tx.query<LoadTrackingRow>(
      `SELECT * FROM load_tracking WHERE organization_id = $1 AND load_id = $2`,
      [organizationId, loadId],
    );
    if (existing.rows.length > 0) {
      const updated = await tx.query<LoadTrackingRow>(
        `UPDATE load_tracking
         SET vehicle_external_id = $3, connection_id = $4, status = 'monitoring',
             last_latitude = $5, last_longitude = $6, last_position_at = $7,
             last_check_in_at = $7, eta_at = NULL, eta_source = 'none',
             eta_stale = FALSE, delay_minutes = NULL, updated_at = now()
         WHERE id = $1 AND organization_id = $2 RETURNING *`,
        [
          existing.rows[0].id,
          organizationId,
          vehicleExternalId,
          position.connection_id,
          position.latitude,
          position.longitude,
          position.recorded_at,
        ],
      );
      return updated.rows[0];
    }
    const inserted = await tx.query<LoadTrackingRow>(
      `INSERT INTO load_tracking
         (organization_id, load_id, vehicle_external_id, connection_id, status,
          last_latitude, last_longitude, last_position_at, last_check_in_at)
       VALUES ($1, $2, $3, $4, 'monitoring', $5, $6, $7, $7) RETURNING *`,
      [
        organizationId,
        loadId,
        vehicleExternalId,
        position.connection_id,
        position.latitude,
        position.longitude,
        position.recorded_at,
      ],
    );
    return inserted.rows[0];
  });
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'tracking.load_linked',
    subject_type: 'load',
    subject_id: loadId,
    details: { vehicle_external_id: vehicleExternalId },
  });
  return row;
}

/** A dispatcher sets a manual ETA. A human owns a manual ETA. */
export async function setManualEta(
  organizationId: string,
  userId: string,
  loadId: string,
  etaAt: string,
): Promise<LoadTrackingRow> {
  const tracking = await getLoadTracking(organizationId, loadId);
  if (!tracking) throw notFound('Load tracking not found: link a vehicle first');
  const eta = new Date(etaAt);
  if (Number.isNaN(eta.getTime()))
    throw new ApiError('VALIDATION_ERROR', 400, 'eta_at is not a valid datetime');
  const updated = await queryOne<LoadTrackingRow>(
    `UPDATE load_tracking
     SET eta_at = $3, eta_source = 'manual', eta_stale = FALSE, updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING *`,
    [tracking.id, organizationId, eta.toISOString()],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'tracking.eta_set',
    subject_type: 'load',
    subject_id: loadId,
    details: { eta_at: eta.toISOString(), eta_source: 'manual' },
  });
  return updated!;
}

/** Open (or refresh) one alert per (load, type); never duplicates. */
async function openAlert(
  organizationId: string,
  loadId: string,
  type: string,
  severity: string,
  message: string,
): Promise<TrackingAlertRow> {
  const row = await queryOne<TrackingAlertRow>(
    `INSERT INTO tracking_alerts (organization_id, load_id, type, severity, message)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (organization_id, load_id, type) WHERE status IN ('open', 'acknowledged')
     DO UPDATE SET message = EXCLUDED.message, severity = EXCLUDED.severity, updated_at = now()
     RETURNING *`,
    [organizationId, loadId, type, severity, message],
  );
  return row!;
}

async function resolveAlertType(
  organizationId: string,
  loadId: string,
  type: string,
): Promise<void> {
  await query(
    `UPDATE tracking_alerts
     SET status = 'resolved', resolved_at = now(), updated_at = now()
     WHERE organization_id = $1 AND load_id = $2 AND type = $3 AND status IN ('open', 'acknowledged')`,
    [organizationId, loadId, type],
  );
}

export interface EvaluationResult {
  load_id: string;
  tracking_status: string;
  last_position_at: string | null;
  minutes_since_last_position: number | null;
  eta_at: string | null;
  eta_source: string;
  eta_usable: boolean;
  alerts: TrackingAlertRow[];
}

/**
 * Evaluate one load's tracking state: refresh the last position,
 * then detect missing check-ins, stale ETAs, delays, and no-data.
 * Pure detection rules are mirrored in apps/agents/load_tracking.
 */
export async function evaluateLoad(
  organizationId: string,
  loadId: string,
  now = new Date(),
): Promise<EvaluationResult> {
  const load = await getLoad(organizationId, loadId);
  const tracking = await getLoadTracking(organizationId, loadId);
  if (!tracking) throw notFound('Load tracking not found: link a vehicle first');
  const position = await getLatestPosition(organizationId, tracking.vehicle_external_id);

  let lastPositionAt = tracking.last_position_at ? new Date(tracking.last_position_at) : null;
  // The newest stored position is authoritative for the last-update
  // time — even when it is older than the cached value (positions are
  // never re-dated in production, but the row must agree with the
  // positions table, not with a stale cache of it).
  if (position) {
    const newest = new Date(position.recorded_at);
    if (!lastPositionAt || newest.getTime() !== lastPositionAt.getTime()) {
      lastPositionAt = newest;
      await query(
        `UPDATE load_tracking
         SET last_latitude = $3, last_longitude = $4, last_position_at = $5,
             last_check_in_at = $5, connection_id = $6, updated_at = now()
         WHERE id = $1 AND organization_id = $2`,
        [
          tracking.id,
          organizationId,
          position.latitude,
          position.longitude,
          position.recorded_at,
          position.connection_id,
        ],
      );
    }
  }
  const minutesSince =
    lastPositionAt === null
      ? null
      : Math.max(0, Math.floor((now.getTime() - lastPositionAt.getTime()) / 60000));

  const alerts: TrackingAlertRow[] = [];
  const isMonitoring = MONITORING_LOAD_STATUSES.includes(load.status);
  const isDelivered = load.status === 'delivered';

  // No data at all for the linked vehicle.
  if (!position && isMonitoring && !isDelivered) {
    alerts.push(
      await openAlert(
        organizationId,
        loadId,
        'no_data',
        'warning',
        `No tracking data is available for vehicle ${tracking.vehicle_external_id} on load ${load.load_number}. Monitoring cannot confirm the load's position.`,
      ),
    );
  } else if (position) {
    await resolveAlertType(organizationId, loadId, 'no_data');
  }

  // Missing check-in: no location update while in transit.
  if (
    !isDelivered &&
    isMonitoring &&
    (minutesSince === null || minutesSince > MISSING_CHECKIN_MINUTES)
  ) {
    const severity = minutesSince !== null && minutesSince > 240 ? 'critical' : 'warning';
    alerts.push(
      await openAlert(
        organizationId,
        loadId,
        'missing_checkin',
        severity,
        minutesSince === null
          ? `No location update has been received for vehicle ${tracking.vehicle_external_id} on load ${load.load_number}.`
          : `No location update for vehicle ${tracking.vehicle_external_id} on load ${load.load_number} in ${minutesSince} minutes (threshold ${MISSING_CHECKIN_MINUTES}).`,
      ),
    );
  } else {
    await resolveAlertType(organizationId, loadId, 'missing_checkin');
  }

  // ETA handling: a provider ETA is usable only with a fresh position.
  let etaUsable = false;
  let etaStale = false;
  if (tracking.eta_at) {
    if (tracking.eta_source === 'manual') {
      etaUsable = true;
    } else if (minutesSince !== null && minutesSince <= ETA_STALE_MINUTES) {
      etaUsable = true;
    } else {
      etaStale = true;
    }
  }
  if (etaStale && !isDelivered) {
    alerts.push(
      await openAlert(
        organizationId,
        loadId,
        'eta_stale',
        'warning',
        `The ETA for load ${load.load_number} is stale: the last location update was ${minutesSince ?? 'never'} minutes ago, so the ETA cannot be trusted.`,
      ),
    );
  } else {
    await resolveAlertType(organizationId, loadId, 'eta_stale');
  }

  // Delay: a usable ETA passed beyond the grace period, load not delivered.
  let delayMinutes: number | null = null;
  if (etaUsable && tracking.eta_at && !isDelivered) {
    const etaMs = new Date(tracking.eta_at).getTime();
    const overdueMs = now.getTime() - etaMs;
    if (overdueMs > DELAY_GRACE_MINUTES * 60000) {
      delayMinutes = Math.floor(overdueMs / 60000);
      alerts.push(
        await openAlert(
          organizationId,
          loadId,
          'delay',
          delayMinutes > 120 ? 'critical' : 'warning',
          `Load ${load.load_number} is ${delayMinutes} minutes past its ETA (${tracking.eta_at}, source: ${tracking.eta_source}) and has not been delivered.`,
        ),
      );
    } else {
      await resolveAlertType(organizationId, loadId, 'delay');
    }
  } else if (!etaUsable) {
    await resolveAlertType(organizationId, loadId, 'delay');
  }

  // A delivered load closes its tracking alerts: there is nothing
  // left to monitor, and an open delay alert must not linger.
  if (load.status === 'delivered') {
    for (const type of ['missing_checkin', 'delay', 'eta_stale', 'no_data']) {
      await resolveAlertType(organizationId, loadId, type);
    }
  }

  const openCount = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM tracking_alerts
     WHERE organization_id = $1 AND load_id = $2 AND status IN ('open', 'acknowledged')`,
    [organizationId, loadId],
  );
  const trackingStatus =
    load.status === 'delivered'
      ? 'delivered'
      : Number(openCount?.n ?? '0') > 0
        ? 'exception'
        : !position
          ? 'no_data'
          : 'monitoring';
  await query(
    `UPDATE load_tracking
     SET status = $3, eta_stale = $4, delay_minutes = $5, updated_at = now()
     WHERE id = $1 AND organization_id = $2`,
    [tracking.id, organizationId, trackingStatus, etaStale, delayMinutes],
  );

  // Record each new alert as a tracking event (deduplicated by alert id).
  for (const alert of alerts) {
    const connectionId = position?.connection_id ?? tracking.connection_id;
    if (!connectionId) continue;
    await query(
      `INSERT INTO tracking_events
         (organization_id, connection_id, provider_event_id, event_type,
          vehicle_external_id, load_id, occurred_at, detail)
       SELECT $1, $2, $3, $4, $5, $6, now(), $7
       WHERE NOT EXISTS (
         SELECT 1 FROM tracking_events
         WHERE organization_id = $1 AND connection_id = $2 AND provider_event_id = $3
       )`,
      [
        organizationId,
        connectionId,
        `alert:${alert.id}`,
        `alert_${alert.type}`,
        tracking.vehicle_external_id,
        loadId,
        JSON.stringify({ alert_id: alert.id, severity: alert.severity, message: alert.message }),
      ],
    );
  }

  return {
    load_id: loadId,
    tracking_status: trackingStatus,
    last_position_at: lastPositionAt ? lastPositionAt.toISOString() : null,
    minutes_since_last_position: minutesSince,
    eta_at: tracking.eta_at,
    eta_source: tracking.eta_source,
    eta_usable: etaUsable,
    alerts,
  };
}

export async function listAlerts(
  organizationId: string,
  loadId: string,
  status?: string,
): Promise<TrackingAlertRow[]> {
  const params: unknown[] = [organizationId, loadId];
  let sql = `SELECT * FROM tracking_alerts WHERE organization_id = $1 AND load_id = $2`;
  if (status) {
    params.push(status);
    sql += ` AND status = $3`;
  }
  sql += ` ORDER BY created_at DESC`;
  return query<TrackingAlertRow>(sql, params as never[]);
}

export async function listLoadEvents(
  organizationId: string,
  loadId: string,
  limit = 50,
): Promise<Record<string, unknown>[]> {
  return query<Record<string, unknown>>(
    `SELECT id, provider_event_id, event_type, vehicle_external_id,
            occurred_at, detail, created_at
     FROM tracking_events
     WHERE organization_id = $1 AND load_id = $2
     ORDER BY occurred_at DESC LIMIT $3`,
    [organizationId, loadId, limit],
  );
}

export async function acknowledgeAlert(
  organizationId: string,
  userId: string,
  alertId: string,
): Promise<TrackingAlertRow> {
  const updated = await queryOne<TrackingAlertRow>(
    `UPDATE tracking_alerts
     SET status = 'acknowledged', acknowledged_by = $3, acknowledged_at = now(), updated_at = now()
     WHERE id = $1 AND organization_id = $2 AND status = 'open' RETURNING *`,
    [alertId, organizationId, userId],
  );
  if (!updated) throw notFound('Open alert not found');
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'tracking.alert_acknowledged',
    subject_type: 'tracking_alert',
    subject_id: alertId,
    details: { load_id: updated.load_id, type: updated.type },
  });
  return updated;
}

export async function resolveAlert(
  organizationId: string,
  userId: string,
  alertId: string,
): Promise<TrackingAlertRow> {
  const updated = await queryOne<TrackingAlertRow>(
    `UPDATE tracking_alerts
     SET status = 'resolved', resolved_by = $3, resolved_at = now(), updated_at = now()
     WHERE id = $1 AND organization_id = $2 AND status IN ('open', 'acknowledged') RETURNING *`,
    [alertId, organizationId, userId],
  );
  if (!updated) throw notFound('Open or acknowledged alert not found');
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'tracking.alert_resolved',
    subject_type: 'tracking_alert',
    subject_id: alertId,
    details: { load_id: updated.load_id, type: updated.type },
  });
  return updated;
}

import jwt from 'jsonwebtoken';
import { fetchWithRetry } from './httpClient';
import { config } from '../config';
import { query, queryOne, withTransaction } from '../db';
import { ApiError, conflict, validationError } from '../errors';
import { audit } from './auditService';
import { decryptSecret, encryptSecret, looksEncrypted } from './cryptoService';
import {
  MotiveClient,
  SamsaraClient,
  buildMotiveAuthorizationUrl,
  exchangeMotiveCode,
  parsePosition,
  refreshMotiveToken,
  type ProviderPosition,
  type TrackingProvider,
} from './trackingAdapter';

/**
 * Tracking service (v0.7.0): connections, sync runs, positions.
 *
 * Credentials are stored AES-256-GCM encrypted (cryptoService) and
 * decrypted only in memory when calling a provider. A connection is
 * per (organization, provider). Sync is a pull, not a webhook: each run
 * fetches the latest vehicle locations, stores one position row per
 * vehicle sample, and records vehicles_seen / positions_stored. A
 * failed run is recorded (failed + error) and never pretends success;
 * an empty provider response is a successful run with zero positions
 * (no data is a fact, not an error). A 401 marks the connection
 * `needs_reauth`; other provider failures mark it `error` only when
 * the credentials themselves are the problem — a transient 500 leaves
 * the connection `connected` and the run `failed`.
 *
 * Positions are provider facts, not load events: linking a position
 * to a load (and deciding a pickup/delivery from it) is v0.7.1.
 */

export interface TrackingConnectionRow {
  id: string;
  organization_id: string;
  provider: TrackingProvider;
  auth_type: 'api_key' | 'oauth';
  api_key_encrypted: string | null;
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  token_expires_at: string | null;
  external_account_id: string | null;
  status: string;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export function serializeConnection(row: TrackingConnectionRow): Record<string, unknown> {
  return {
    id: row.id,
    organization_id: row.organization_id,
    provider: row.provider,
    auth_type: row.auth_type,
    external_account_id: row.external_account_id,
    status: row.status,
    last_sync_at: row.last_sync_at,
    last_error: row.last_error,
    has_credentials: Boolean(row.api_key_encrypted ?? row.access_token_encrypted),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getConnection(
  organizationId: string,
  provider: TrackingProvider,
): Promise<TrackingConnectionRow | null> {
  return queryOne<TrackingConnectionRow>(
    `SELECT * FROM tracking_connections WHERE organization_id = $1 AND provider = $2 AND deleted_at IS NULL`,
    [organizationId, provider],
  );
}

export async function listConnections(organizationId: string): Promise<TrackingConnectionRow[]> {
  return query<TrackingConnectionRow>(
    `SELECT * FROM tracking_connections WHERE organization_id = $1 AND deleted_at IS NULL ORDER BY provider`,
    [organizationId],
  );
}

/** Store an API key (Samsara token / Motive company API key) encrypted. */
export async function connectApiKey(
  organizationId: string,
  userId: string,
  provider: TrackingProvider,
  apiKey: string,
): Promise<TrackingConnectionRow> {
  if (!apiKey || apiKey.trim().length < 8) {
    throw validationError('An API key of at least 8 characters is required');
  }
  const encrypted = encryptSecret(apiKey.trim());
  const row = await withTransaction(async (tx) => {
    const existing = await tx.query<TrackingConnectionRow>(
      `SELECT * FROM tracking_connections WHERE organization_id = $1 AND provider = $2 AND deleted_at IS NULL`,
      [organizationId, provider],
    );
    if (existing.rows.length > 0) {
      const updated = await tx.query<TrackingConnectionRow>(
        `UPDATE tracking_connections
         SET auth_type = 'api_key', api_key_encrypted = $3, access_token_encrypted = NULL,
             refresh_token_encrypted = NULL, token_expires_at = NULL,
             status = 'connected', last_error = NULL, updated_at = now()
         WHERE id = $1 AND organization_id = $2 RETURNING *`,
        [existing.rows[0].id, organizationId, encrypted],
      );
      return updated.rows[0];
    }
    const inserted = await tx.query<TrackingConnectionRow>(
      `INSERT INTO tracking_connections
         (organization_id, provider, auth_type, api_key_encrypted, status)
       VALUES ($1, $2, 'api_key', $3, 'connected') RETURNING *`,
      [organizationId, provider, encrypted],
    );
    return inserted.rows[0];
  });
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'tracking.connected',
    subject_type: 'tracking_connection',
    subject_id: row.id,
    details: { provider, auth_type: 'api_key' },
  });
  return row;
}

/** Motive OAuth authorization URL; 503 until MOTIVE_CLIENT_ID is set. */
export function buildMotiveAuthUrl(organizationId: string): {
  authorization_url: string;
  state: string;
} {
  const state = jwt.sign(
    { org: organizationId, provider: 'motive', nonce: Math.random().toString(36).slice(2) },
    config.JWT_SECRET,
    { expiresIn: '10m' },
  );
  return { authorization_url: buildMotiveAuthorizationUrl(state), state };
}

/** Motive OAuth callback: exchange the code, store tokens encrypted. */
export async function handleMotiveCallback(
  code: string,
  state: string,
): Promise<{ connected: boolean; provider: string; connection_id: string }> {
  if (!code || !state) throw validationError('Missing code or state in the OAuth callback');
  let decoded: { org: string; provider: string };
  try {
    decoded = jwt.verify(state, config.JWT_SECRET, { algorithms: ['HS256'] }) as typeof decoded;
  } catch {
    throw new ApiError('FORBIDDEN', 403, 'Invalid or expired OAuth state');
  }
  if (decoded.provider !== 'motive') {
    throw new ApiError('FORBIDDEN', 403, 'OAuth state does not match this provider');
  }
  const tokens = await exchangeMotiveCode(code);
  const expiresAt = tokens.expires_in
    ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
    : null;
  const connectionId = await withTransaction(async (tx) => {
    const existing = await tx.query<{ id: string }>(
      `SELECT id FROM tracking_connections WHERE organization_id = $1 AND provider = 'motive' AND deleted_at IS NULL`,
      [decoded.org],
    );
    if (existing.rows.length > 0) {
      const id = existing.rows[0].id as string;
      await tx.query(
        `UPDATE tracking_connections
         SET auth_type = 'oauth', api_key_encrypted = NULL,
             access_token_encrypted = $3, refresh_token_encrypted = $4,
             token_expires_at = $5, status = 'connected', last_error = NULL, updated_at = now()
         WHERE id = $1 AND organization_id = $2`,
        [
          id,
          decoded.org,
          encryptSecret(tokens.access_token),
          tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
          expiresAt,
        ],
      );
      return id;
    }
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO tracking_connections
         (organization_id, provider, auth_type, access_token_encrypted,
          refresh_token_encrypted, token_expires_at, status)
       VALUES ($1, 'motive', 'oauth', $2, $3, $4, 'connected') RETURNING id`,
      [
        decoded.org,
        encryptSecret(tokens.access_token),
        tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
        expiresAt,
      ],
    );
    return inserted.rows[0].id as string;
  });
  await audit({
    organization_id: decoded.org,
    actor_type: 'system',
    actor_id: 'oauth-callback',
    action: 'tracking.connected',
    subject_type: 'tracking_connection',
    subject_id: connectionId,
    details: { provider: 'motive', auth_type: 'oauth' },
  });
  return { connected: true, provider: 'motive', connection_id: connectionId };
}

export async function disconnectConnection(
  organizationId: string,
  userId: string,
  provider: TrackingProvider,
): Promise<void> {
  const connection = await getConnection(organizationId, provider);
  if (!connection) throw conflict(`No ${provider} connection exists for this organization`);
  await query(
    `UPDATE tracking_connections
     SET api_key_encrypted = NULL, access_token_encrypted = NULL,
         refresh_token_encrypted = NULL, token_expires_at = NULL,
         status = 'disconnected', last_error = NULL, updated_at = now()
     WHERE id = $1 AND organization_id = $2`,
    [connection.id, organizationId],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'tracking.disconnected',
    subject_type: 'tracking_connection',
    subject_id: connection.id,
    details: { provider },
  });
}

async function clientFor(
  connection: TrackingConnectionRow,
): Promise<{ fetchPositions: () => Promise<ProviderPosition[]> }> {
  if (connection.provider === 'samsara') {
    if (!connection.api_key_encrypted) {
      throw conflict('The Samsara connection has no API token stored. Reconnect it.');
    }
    const client = new SamsaraClient(decryptSecret(connection.api_key_encrypted));
    return { fetchPositions: () => client.listVehicleLocations() };
  }
  // Motive: API key or OAuth access token (refresh when expired).
  if (connection.auth_type === 'oauth') {
    if (!connection.access_token_encrypted) {
      throw conflict('The Motive connection has no access token stored. Reconnect it.');
    }
    let accessToken = decryptSecret(connection.access_token_encrypted);
    const expired =
      connection.token_expires_at && new Date(connection.token_expires_at).getTime() <= Date.now();
    if (expired && connection.refresh_token_encrypted) {
      const refreshed = await refreshMotiveToken(decryptSecret(connection.refresh_token_encrypted));
      accessToken = refreshed.access_token;
      await query(
        `UPDATE tracking_connections
         SET access_token_encrypted = $2,
             refresh_token_encrypted = COALESCE($3, refresh_token_encrypted),
             token_expires_at = $4, updated_at = now()
         WHERE id = $1`,
        [
          connection.id,
          encryptSecret(refreshed.access_token),
          refreshed.refresh_token ? encryptSecret(refreshed.refresh_token) : null,
          refreshed.expires_in
            ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString()
            : null,
        ],
      );
    }
    // OAuth Motive calls use the same locations endpoint with a Bearer
    // token instead of the X-API-Key header.
    const base = process.env.MOTIVE_API_BASE_URL ?? config.MOTIVE_API_BASE_URL;
    return {
      fetchPositions: async () => {
        const res = await fetchWithRetry(`${base}/v1/vehicle_locations`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok) {
          throw new ApiError(
            'INTEGRATION_ERROR',
            502,
            `motive API failed (${res.status}): ${typeof body.message === 'string' ? body.message : 'unknown error'}`,
          );
        }
        const items: unknown[] = Array.isArray(body)
          ? body
          : Array.isArray(body.data)
            ? body.data
            : Array.isArray(body.vehicles)
              ? body.vehicles
              : [];
        const positions: ProviderPosition[] = [];
        for (const item of items) {
          if (typeof item === 'object' && item !== null) {
            const parsed = parsePosition('motive', item as Record<string, unknown>);
            if (parsed) positions.push(parsed);
          }
        }
        return positions;
      },
    };
  }
  if (!connection.api_key_encrypted) {
    throw conflict('The Motive connection has no API key stored. Reconnect it.');
  }
  const client = new MotiveClient(decryptSecret(connection.api_key_encrypted));
  return { fetchPositions: () => client.listVehicleLocations() };
}

export interface SyncRunResult {
  run_id: string;
  status: 'succeeded' | 'failed';
  vehicles_seen: number;
  positions_stored: number;
  error: string | null;
}

/**
 * Run one sync for a connection. Always creates a sync run row; a
 * failure is recorded on the run and (for credential failures) on the
 * connection — never swallowed. Positions are deduplicated by
 * (vehicle, recorded_at): a provider re-delivering the same sample
 * does not create a second row.
 */
export async function runSync(
  organizationId: string,
  userId: string,
  provider: TrackingProvider,
): Promise<SyncRunResult> {
  const connection = await getConnection(organizationId, provider);
  if (!connection) {
    throw conflict(`No ${provider} connection exists for this organization`);
  }
  if (connection.status !== 'connected') {
    throw conflict(
      `The ${provider} connection is '${connection.status}'. Reconnect it before syncing.`,
    );
  }
  const run = await queryOne<{ id: string }>(
    `INSERT INTO tracking_sync_runs (organization_id, connection_id)
     VALUES ($1, $2) RETURNING id`,
    [organizationId, connection.id],
  );
  const runId = run!.id;
  try {
    const client = await clientFor(connection);
    const positions = await client.fetchPositions();
    let stored = 0;
    for (const position of positions) {
      const inserted = await queryOne<{ id: string }>(
        `INSERT INTO tracking_positions
           (organization_id, connection_id, vehicle_external_id, vehicle_name,
            latitude, longitude, speed_mph, heading_degrees, recorded_at, raw)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
         WHERE NOT EXISTS (
           SELECT 1 FROM tracking_positions
           WHERE organization_id = $1 AND connection_id = $2
             AND vehicle_external_id = $3 AND recorded_at = $9
         ) RETURNING id`,
        [
          organizationId,
          connection.id,
          position.vehicleExternalId,
          position.vehicleName,
          position.latitude,
          position.longitude,
          position.speedMph,
          position.headingDegrees,
          position.recordedAt,
          JSON.stringify(position.raw),
        ],
      );
      if (inserted) stored += 1;
    }
    await query(
      `UPDATE tracking_sync_runs
       SET status = 'succeeded', vehicles_seen = $2, positions_stored = $3,
           finished_at = now() WHERE id = $1`,
      [runId, positions.length, stored],
    );
    await query(
      `UPDATE tracking_connections SET last_sync_at = now(), last_error = NULL, updated_at = now()
       WHERE id = $1`,
      [connection.id],
    );
    await audit({
      organization_id: organizationId,
      actor_type: 'user',
      actor_id: userId,
      action: 'tracking.sync_succeeded',
      subject_type: 'tracking_sync_run',
      subject_id: runId,
      details: { provider, vehicles_seen: positions.length, positions_stored: stored },
    });
    return {
      run_id: runId,
      status: 'succeeded',
      vehicles_seen: positions.length,
      positions_stored: stored,
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown sync error';
    const isAuthFailure = err instanceof ApiError && (err.status === 401 || err.status === 403);
    await query(
      `UPDATE tracking_sync_runs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`,
      [runId, message],
    );
    await query(
      `UPDATE tracking_connections
       SET status = $2, last_error = $3, updated_at = now() WHERE id = $1`,
      [
        connection.id,
        isAuthFailure ? 'needs_reauth' : 'connected',
        isAuthFailure ? message : connection.last_error,
      ],
    );
    await audit({
      organization_id: organizationId,
      actor_type: 'user',
      actor_id: userId,
      action: 'tracking.sync_failed',
      subject_type: 'tracking_sync_run',
      subject_id: runId,
      details: { provider, error: message },
    });
    return {
      run_id: runId,
      status: 'failed',
      vehicles_seen: 0,
      positions_stored: 0,
      error: message,
    };
  }
}

export async function listSyncRuns(
  organizationId: string,
  connectionId: string,
  limit = 20,
): Promise<Record<string, unknown>[]> {
  const rows = await query<Record<string, unknown>>(
    `SELECT id, organization_id, connection_id, status, vehicles_seen,
            positions_stored, events_stored, error, started_at, finished_at
     FROM tracking_sync_runs
     WHERE organization_id = $1 AND connection_id = $2
     ORDER BY started_at DESC LIMIT $3`,
    [organizationId, connectionId, limit],
  );
  return rows;
}

export async function listPositions(
  organizationId: string,
  vehicleExternalId: string,
  limit = 50,
): Promise<Record<string, unknown>[]> {
  return query<Record<string, unknown>>(
    `SELECT p.id, p.vehicle_external_id, p.vehicle_name, p.latitude, p.longitude,
            p.speed_mph, p.heading_degrees, p.recorded_at, p.received_at,
            c.provider
     FROM tracking_positions p
     JOIN tracking_connections c ON c.id = p.connection_id
     WHERE p.organization_id = $1 AND p.vehicle_external_id = $2
     ORDER BY p.recorded_at DESC LIMIT $3`,
    [organizationId, vehicleExternalId, limit],
  );
}

/** True when a stored credential value is encrypted, never plaintext. */
export function credentialIsEncrypted(value: string | null): boolean {
  return looksEncrypted(value);
}

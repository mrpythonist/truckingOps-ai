import { config } from '../config';
import { fetchWithRetry } from './httpClient';
import { ApiError } from '../errors';

/**
 * Tracking provider adapters (v0.7.0): Samsara and Motive.
 *
 * Endpoints verified live 2026-12-05 (search of the official docs):
 * - Samsara: GET https://api.samsara.com/fleet/vehicles/locations,
 *   `Authorization: Bearer <token>`, response `data[]` with `id`, `name`
 *   and `location: { latitude, longitude, heading, speed (mph), time }`.
 *   Paginated via `pagination.hasNextPage` / `endCursor`; the docs warn
 *   a page can be empty while `hasNextPage` is true, so the adapter
 *   keeps paginating until it is false. The newer
 *   `/fleet/vehicles/stats?types=gps` snapshot exists but is not used
 *   here — the locations endpoint is the documented stable one.
 * - Motive: GET https://api.gomotive.com/v1/vehicle_locations, auth
 *   `X-API-Key` (company API key, Admin > Developers > API Access) or
 *   OAuth 2.0 (authorize https://api.gomotive.com/oauth/authorize,
 *   token https://api.gomotive.com/oauth/token; auth code TTL 10
 *   minutes — exchange immediately). The v1 response shape is NOT
 *   verified against a live account: the adapter parses defensively
 *   (array root, `data`, or `vehicles`; per-vehicle `location` object
 *   or flat latitude/longitude fields) and the stub tests use the field
 *   names from Motive's own changelog summary (vehicle id, latitude,
 *   longitude, speed, heading, current driver).
 *
 * No live provider account is connected by this code alone: with no
 * credentials stored the service refuses honestly (409), and the base
 * URLs are env-overridable so tests can point the adapters at a local
 * stub server. Neither provider's pricing nor rate limits are
 * published; a customer whose Samsara/Motive plan excludes API access
 * gets a provider 403, which the sync records as a failed run, not a
 * silent success.
 */

export type TrackingProvider = 'samsara' | 'motive';

export interface ProviderPosition {
  vehicleExternalId: string;
  vehicleName: string | null;
  latitude: number;
  longitude: number;
  speedMph: number | null;
  headingDegrees: number | null;
  recordedAt: string;
  raw: Record<string, unknown>;
}

export interface ProviderEvent {
  providerEventId: string;
  eventType: string;
  vehicleExternalId: string | null;
  occurredAt: string;
  detail: Record<string, unknown>;
}

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

export function trackingNotConfigured(provider: TrackingProvider): ApiError {
  return new ApiError(
    'INTEGRATION_ERROR',
    503,
    provider === 'samsara'
      ? 'Samsara is not configured: set the SAMSARA_API_BASE_URL environment variable (and store a Samsara API token on the connection). No live Samsara account is connected.'
      : 'Motive is not configured: set the MOTIVE_CLIENT_ID and MOTIVE_CLIENT_SECRET environment variables (or store a Motive API key on the connection). No live Motive account is connected.',
  );
}

function samsaraBase(): string {
  return env('SAMSARA_API_BASE_URL') ?? config.SAMSARA_API_BASE_URL;
}

function motiveBase(): string {
  return env('MOTIVE_API_BASE_URL') ?? config.MOTIVE_API_BASE_URL;
}

function motiveClientId(): string | undefined {
  return env('MOTIVE_CLIENT_ID') ?? config.MOTIVE_CLIENT_ID;
}

function motiveClientSecret(): string | undefined {
  return env('MOTIVE_CLIENT_SECRET') ?? config.MOTIVE_CLIENT_SECRET;
}

function motiveAuthUrl(): string {
  return env('MOTIVE_AUTH_URL') ?? config.MOTIVE_AUTH_URL;
}

function motiveTokenUrl(): string {
  return env('MOTIVE_TOKEN_URL') ?? config.MOTIVE_TOKEN_URL;
}

function motiveRedirectUri(): string {
  return env('MOTIVE_REDIRECT_URI') ?? config.MOTIVE_REDIRECT_URI;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** A position is usable only with a valid lat/lng and a timestamp. */
export function parsePosition(
  provider: TrackingProvider,
  item: Record<string, unknown>,
): ProviderPosition | null {
  const vehicleExternalId =
    asString(item.id) ?? asString(item.vehicle_id) ?? asString(item.vehicleId);
  const location = isRecord(item.location) ? item.location : item;
  const latitude = asNumber(location.latitude ?? location.lat);
  const longitude = asNumber(location.longitude ?? location.lng ?? location.lon);
  const recordedAt =
    asString(location.time) ??
    asString(location.timestamp) ??
    asString(item.recorded_at) ??
    asString(item.updated_at);
  if (!vehicleExternalId || latitude === null || longitude === null || !recordedAt) {
    return null;
  }
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  const time = new Date(recordedAt);
  if (Number.isNaN(time.getTime())) return null;
  return {
    vehicleExternalId,
    vehicleName: asString(item.name) ?? asString(item.number) ?? null,
    latitude,
    longitude,
    speedMph: asNumber(location.speed ?? location.speed_mph),
    headingDegrees: asNumber(location.heading ?? location.heading_degrees),
    recordedAt: time.toISOString(),
    raw: item,
  };
}

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  provider: TrackingProvider,
): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchWithRetry(url, { headers });
  } catch (err) {
    throw new ApiError(
      'INTEGRATION_ERROR',
      502,
      `${provider} request failed: ${err instanceof Error ? err.message : 'network error'}`,
    );
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401 || res.status === 403) {
    throw new ApiError(
      'INTEGRATION_ERROR',
      res.status,
      `${provider} rejected the credentials (${res.status}). Check the stored token/key and whether the customer's plan includes API access.`,
    );
  }
  if (res.status === 429) {
    throw new ApiError(
      'INTEGRATION_ERROR',
      502,
      `${provider} rate-limited the request (429). Sync again later; the run is recorded as failed, not silent.`,
    );
  }
  if (!res.ok) {
    const message =
      typeof body.message === 'string'
        ? body.message
        : typeof body.error === 'string'
          ? body.error
          : 'unknown error';
    throw new ApiError(
      'INTEGRATION_ERROR',
      502,
      `${provider} API failed (${res.status}): ${message}`,
    );
  }
  return body;
}

export class SamsaraClient {
  constructor(private readonly apiToken: string) {}

  buildAuthorizationHeader(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiToken}` };
  }

  /** Latest location snapshot for every vehicle (all pages). */
  async listVehicleLocations(): Promise<ProviderPosition[]> {
    const positions: ProviderPosition[] = [];
    let after: string | null = null;
    for (let page = 0; page < 50; page++) {
      const url = new URL(`${samsaraBase()}/fleet/vehicles/locations`);
      if (after) url.searchParams.set('after', after);
      const body = await fetchJson(url.toString(), this.buildAuthorizationHeader(), 'samsara');
      const items = Array.isArray(body.data) ? body.data : [];
      for (const item of items) {
        if (isRecord(item)) {
          const parsed = parsePosition('samsara', item);
          if (parsed) positions.push(parsed);
        }
      }
      const pagination = isRecord(body.pagination) ? body.pagination : null;
      const hasNext = pagination?.hasNextPage === true;
      const endCursor = asString(pagination?.endCursor);
      if (!hasNext || !endCursor) break;
      after = endCursor;
    }
    return positions;
  }
}

export class MotiveClient {
  constructor(private readonly apiKey: string) {}

  buildAuthorizationHeader(): Record<string, string> {
    return { 'X-API-Key': this.apiKey };
  }

  /** Latest vehicle locations (v1). Response shape parsed defensively. */
  async listVehicleLocations(): Promise<ProviderPosition[]> {
    const body = await fetchJson(
      `${motiveBase()}/v1/vehicle_locations`,
      this.buildAuthorizationHeader(),
      'motive',
    );
    const items: unknown[] = Array.isArray(body)
      ? body
      : Array.isArray(body.data)
        ? body.data
        : Array.isArray(body.vehicles)
          ? body.vehicles
          : [];
    const positions: ProviderPosition[] = [];
    for (const item of items) {
      if (isRecord(item)) {
        const parsed = parsePosition('motive', item);
        if (parsed) positions.push(parsed);
      }
    }
    return positions;
  }
}

export interface MotiveTokenResult {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

export function motiveNotConfigured(): ApiError {
  return new ApiError(
    'INTEGRATION_ERROR',
    503,
    'Motive OAuth is not configured: set the MOTIVE_CLIENT_ID and MOTIVE_CLIENT_SECRET environment variables. No live Motive account is connected.',
  );
}

/** Motive OAuth 2.0 authorization URL (auth code TTL is 10 minutes). */
export function buildMotiveAuthorizationUrl(state: string): string {
  const clientId = motiveClientId();
  if (!clientId) throw motiveNotConfigured();
  const url = new URL(motiveAuthUrl());
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', motiveRedirectUri());
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('state', state);
  return url.toString();
}

export async function exchangeMotiveCode(code: string): Promise<MotiveTokenResult> {
  const clientId = motiveClientId();
  const clientSecret = motiveClientSecret();
  if (!clientId || !clientSecret) throw motiveNotConfigured();
  const res = await fetchWithRetry(motiveTokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: motiveRedirectUri(),
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof body.access_token !== 'string') {
    throw new ApiError(
      'INTEGRATION_ERROR',
      502,
      `Motive token exchange failed (${res.status}): ${typeof body.error_description === 'string' ? body.error_description : 'no access_token'}`,
    );
  }
  return {
    access_token: body.access_token,
    refresh_token: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
    expires_in: typeof body.expires_in === 'number' ? body.expires_in : undefined,
  };
}

export async function refreshMotiveToken(refreshToken: string): Promise<MotiveTokenResult> {
  const clientId = motiveClientId();
  const clientSecret = motiveClientSecret();
  if (!clientId || !clientSecret) throw motiveNotConfigured();
  const res = await fetchWithRetry(motiveTokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof body.access_token !== 'string') {
    throw new ApiError(
      'INTEGRATION_ERROR',
      502,
      `Motive token refresh failed (${res.status}): ${typeof body.error_description === 'string' ? body.error_description : 'no access_token'}`,
    );
  }
  return {
    access_token: body.access_token,
    refresh_token: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
    expires_in: typeof body.expires_in === 'number' ? body.expires_in : undefined,
  };
}

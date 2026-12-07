import { createServer, type Server } from 'node:http';

/**
 * Shared stub tracking-provider server for tests (v0.7.0+).
 *
 * Implements the slice of each provider API the adapter uses:
 * - Samsara: GET /fleet/vehicles/locations (Bearer), paginated
 *   `data[]` with `location: { latitude, longitude, heading, speed,
 *   time }`.
 * - Motive: GET /v1/vehicle_locations (`X-API-Key`), `vehicles[]`
 *   with a `location` object; POST /oauth/token for the OAuth flow.
 * Nothing here touches a live Samsara or Motive account. Each started
 * stub keeps its own data and failure switches, so test files stay
 * independent.
 *
 * The adapters read their base URLs from process.env at call time, so
 * set SAMSARA_API_BASE_URL / MOTIVE_API_BASE_URL (and
 * MOTIVE_TOKEN_URL / MOTIVE_CLIENT_ID / MOTIVE_CLIENT_SECRET for the
 * OAuth path) after starting the stub and delete them when done.
 */

export interface TrackingStub {
  base: string;
  locationCalls: () => number;
  setFailNext: (status: number) => void;
  /** Fail the next N location calls with the status (default 1 via setFailNext). */
  setFailNextCount: (status: number, count: number) => void;
  setVehicles: (vehicles: Record<string, unknown>[]) => void;
  close: () => void;
}

export async function startTrackingStub(): Promise<TrackingStub> {
  let locationCalls = 0;
  let failNext = 0;
  let failNextCount = 0;
  // Default vehicles report "now" so a sync gives fresh positions; tests
  // that need stale data move recorded_at back with SQL.
  const nowIso = new Date().toISOString();
  let vehicles: Record<string, unknown>[] = [
    {
      id: 'veh-samsara-1',
      name: 'Unit 101',
      location: {
        latitude: 32.7767,
        longitude: -96.797,
        heading: 90,
        speed: 55,
        time: nowIso,
      },
    },
    {
      id: 'veh-samsara-2',
      name: 'Unit 102',
      location: {
        latitude: 33.0198,
        longitude: -96.6989,
        heading: 180,
        speed: 0,
        time: nowIso,
      },
    },
  ];

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const auth = req.headers.authorization ?? '';
    const apiKey = req.headers['x-api-key'];
    const authorized =
      auth === 'Bearer stub-tracking-token' ||
      auth === 'Bearer stub-motive-access-token' ||
      apiKey === 'stub-tracking-key';
    if (req.method === 'POST' && url.pathname === '/oauth/token') {
      send(200, {
        access_token: 'stub-motive-access-token',
        refresh_token: 'stub-motive-refresh-token',
        expires_in: 7200,
        token_type: 'Bearer',
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/fleet/vehicles/locations') {
      locationCalls += 1;
      if (!authorized) {
        send(401, { message: 'Unauthorized' });
        return;
      }
      if (failNextCount > 0) {
        const status = failNext;
        failNextCount -= 1;
        send(status, { message: `stub failure ${status}` });
        return;
      }
      // One page only: the stub fleet fits in a single page.
      send(200, { data: vehicles, pagination: { hasNextPage: false, endCursor: null } });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/vehicle_locations') {
      locationCalls += 1;
      if (!authorized) {
        send(401, { message: 'Unauthorized' });
        return;
      }
      if (failNextCount > 0) {
        const status = failNext;
        failNextCount -= 1;
        send(status, { message: `stub failure ${status}` });
        return;
      }
      send(200, { vehicles });
      return;
    }
    send(404, { message: 'Not found' });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    base: `http://127.0.0.1:${port}`,
    locationCalls: () => locationCalls,
    setFailNext: (status: number) => {
      failNext = status;
      failNextCount = 1;
    },
    setFailNextCount: (status: number, count: number) => {
      failNext = status;
      failNextCount = count;
    },
    setVehicles: (next: Record<string, unknown>[]) => {
      vehicles = next;
    },
    close: () => {
      server.close();
    },
  };
}

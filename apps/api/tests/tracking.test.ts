import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { query } from '../src/db';
import { app, closeTestResources, registerOrg } from './helpers';
import { startTrackingStub, type TrackingStub } from './trackingStub';

/**
 * Tracking Integration Framework (v0.7.0): Samsara + Motive adapters,
 * encrypted credentials, sync runs, positions. All provider traffic
 * goes to the local stub server — no live Samsara or Motive account.
 */

describe('tracking integration framework', () => {
  let stub: TrackingStub;

  beforeAll(async () => {
    stub = await startTrackingStub();
    process.env.SAMSARA_API_BASE_URL = stub.base;
    process.env.MOTIVE_API_BASE_URL = stub.base;
    process.env.MOTIVE_TOKEN_URL = `${stub.base}/oauth/token`;
    process.env.MOTIVE_CLIENT_ID = 'stub-motive-client';
    process.env.MOTIVE_CLIENT_SECRET = 'stub-motive-secret';
    process.env.MOTIVE_REDIRECT_URI = 'http://localhost:3001/v1/tracking/motive/callback';
  });

  afterAll(async () => {
    delete process.env.SAMSARA_API_BASE_URL;
    delete process.env.MOTIVE_API_BASE_URL;
    delete process.env.MOTIVE_TOKEN_URL;
    delete process.env.MOTIVE_CLIENT_ID;
    delete process.env.MOTIVE_CLIENT_SECRET;
    delete process.env.MOTIVE_REDIRECT_URI;
    stub.close();
    await closeTestResources();
  });

  it('sync with no connection is a 409, not a silent success', async () => {
    const org = await registerOrg('trk-noconn');
    const res = await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(409);
  });

  it('connect stores the API key encrypted and sync stores positions', async () => {
    const org = await registerOrg('trk-samsara');
    const connect = await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    expect(connect.status).toBe(201);
    expect(connect.body.data.status).toBe('connected');
    expect(connect.body.data).not.toHaveProperty('api_key_encrypted');
    expect(connect.body.data.has_credentials).toBe(true);

    const stored = await query<{ api_key_encrypted: string }>(
      `SELECT api_key_encrypted FROM tracking_connections WHERE organization_id = $1 AND provider = 'samsara'`,
      [org.organization_id],
    );
    expect(stored[0].api_key_encrypted.startsWith('v1:')).toBe(true);
    expect(stored[0].api_key_encrypted).not.toContain('stub-tracking-token');

    const sync = await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(sync.status).toBe(200);
    expect(sync.body.data.status).toBe('succeeded');
    expect(sync.body.data.vehicles_seen).toBe(2);
    expect(sync.body.data.positions_stored).toBe(2);

    const positions = await request(app)
      .get('/v1/tracking/positions/veh-samsara-1')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(positions.status).toBe(200);
    expect(positions.body.data).toHaveLength(1);
    expect(positions.body.data[0].latitude).toBe(32.7767);
    expect(positions.body.data[0].speed_mph).toBe(55);
  });

  it('a second sync does not duplicate positions', async () => {
    const org = await registerOrg('trk-dedupe');
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const second = await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(second.body.data.positions_stored).toBe(0);
    expect(second.body.data.vehicles_seen).toBe(2);
    const count = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM tracking_positions WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(count[0].n).toBe('2');
  });

  it('a provider 500 fails the run and leaves the connection connected', async () => {
    const org = await registerOrg('trk-500');
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    // Fail all three in-call attempts (fetchWithRetry retries 500s),
    // so the run itself fails.
    stub.setFailNextCount(500, 3);
    const sync = await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(sync.body.data.status).toBe('failed');
    expect(sync.body.data.error).toMatch(/500/);
    const connection = await request(app)
      .get('/v1/tracking/connections/samsara')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(connection.body.data.status).toBe('connected');
    const runs = await request(app)
      .get('/v1/tracking/connections/samsara/sync-runs')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(runs.body.data[0].status).toBe('failed');
  });

  it('a provider 401 marks the connection needs_reauth', async () => {
    const org = await registerOrg('trk-401');
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    stub.setFailNext(401);
    const sync = await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(sync.body.data.status).toBe('failed');
    const connection = await request(app)
      .get('/v1/tracking/connections/samsara')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(connection.body.data.status).toBe('needs_reauth');
    // A needs_reauth connection refuses to sync until reconnected.
    const retry = await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(retry.status).toBe(409);
  });

  it('Motive connects with an API key and syncs', async () => {
    const org = await registerOrg('trk-motive');
    const connect = await request(app)
      .post('/v1/tracking/connections/motive/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-key' });
    expect(connect.status).toBe(201);
    const sync = await request(app)
      .post('/v1/tracking/connections/motive/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(sync.body.data.status).toBe('succeeded');
    expect(sync.body.data.vehicles_seen).toBe(2);
  });

  it('Motive OAuth authorize + callback stores encrypted tokens', async () => {
    const org = await registerOrg('trk-motive-oauth');
    const auth = await request(app)
      .get('/v1/tracking/connections/motive/authorize')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(auth.status).toBe(200);
    expect(auth.body.data.authorization_url).toContain('api.gomotive.com/oauth/authorize');
    const state = new URL(auth.body.data.authorization_url as string).searchParams.get('state');
    const callback = await request(app).get(
      `/v1/tracking/motive/callback?code=stub-auth-code&state=${encodeURIComponent(state ?? '')}`,
    );
    expect(callback.status).toBe(200);
    expect(callback.body.data.connected).toBe(true);
    const stored = await query<{ access_token_encrypted: string; refresh_token_encrypted: string }>(
      `SELECT access_token_encrypted, refresh_token_encrypted FROM tracking_connections WHERE organization_id = $1 AND provider = 'motive'`,
      [org.organization_id],
    );
    expect(stored[0].access_token_encrypted.startsWith('v1:')).toBe(true);
    expect(stored[0].access_token_encrypted).not.toContain('stub-motive-access-token');
    expect(stored[0].refresh_token_encrypted.startsWith('v1:')).toBe(true);
    // The OAuth connection syncs with its Bearer token.
    const sync = await request(app)
      .post('/v1/tracking/connections/motive/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(sync.body.data.status).toBe('succeeded');
  });

  it('Samsara authorize is refused: Samsara connects with an API token', async () => {
    const org = await registerOrg('trk-sam-auth');
    const res = await request(app)
      .get('/v1/tracking/connections/samsara/authorize')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(400);
  });

  it('disconnect deletes credentials and refuses further sync', async () => {
    const org = await registerOrg('trk-disc');
    await request(app)
      .post('/v1/tracking/connections/motive/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-key' });
    const disc = await request(app)
      .post('/v1/tracking/connections/motive/disconnect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(disc.status).toBe(200);
    const stored = await query<{ api_key_encrypted: string | null }>(
      `SELECT api_key_encrypted FROM tracking_connections WHERE organization_id = $1 AND provider = 'motive'`,
      [org.organization_id],
    );
    expect(stored[0].api_key_encrypted).toBeNull();
    const sync = await request(app)
      .post('/v1/tracking/connections/motive/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(sync.status).toBe(409);
  });

  it('a second organization cannot read another org positions', async () => {
    const orgA = await registerOrg('trk-iso-a');
    const orgB = await registerOrg('trk-iso-b');
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({});
    const positions = await request(app)
      .get('/v1/tracking/positions/veh-samsara-1')
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(positions.status).toBe(200);
    expect(positions.body.data).toHaveLength(0);
    const otherConnection = await request(app)
      .get('/v1/tracking/connections/samsara')
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(otherConnection.status).toBe(404);
  });

  it('a short API key is refused', async () => {
    const org = await registerOrg('trk-shortkey');
    const res = await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'short' });
    expect(res.status).toBe(400);
  });
});

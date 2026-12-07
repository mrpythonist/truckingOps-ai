import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { query, queryOne } from '../src/db';
import { app, closeTestResources, registerOrg, seedDeliveredLoad, uniqueEmail } from './helpers';
import { startTrackingStub, type TrackingStub } from './trackingStub';

/**
 * Tracking and Communication Reliability battery (v0.7.5): the failure
 * modes the platform must survive — missing GPS data, delayed updates,
 * incorrect ETAs, provider communication failures, duplicate events,
 * unauthorized dispatch actions — and the escalation policies that
 * must fire at the right severity. All provider traffic goes to the
 * local stub server — no live Samsara or Motive account.
 *
 * The same scenarios are measured end-to-end by
 * apps/api/scripts/measure-tracking-reliability.ts, which reports the
 * pass counts in docs/tracking-reliability-measurements.json.
 */

describe('tracking and communication reliability (v0.7.5)', () => {
  let stub: TrackingStub;

  beforeAll(async () => {
    stub = await startTrackingStub();
    process.env.SAMSARA_API_BASE_URL = stub.base;
    process.env.MOTIVE_API_BASE_URL = stub.base;
  });

  afterAll(async () => {
    delete process.env.SAMSARA_API_BASE_URL;
    delete process.env.MOTIVE_API_BASE_URL;
    stub.close();
    await closeTestResources();
  });

  async function connectAndSync(org: { access_token: string }): Promise<number> {
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    const res = await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    return res.status;
  }

  async function seedTrackedLoad(status = 'in_transit'): Promise<{
    org: Awaited<ReturnType<typeof registerOrg>>;
    loadId: string;
  }> {
    const org = await registerOrg(`rel-load-${status}-${Date.now()}`);
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE loads SET status = $2 WHERE id = $1`, [loadId, status]);
    expect(await connectAndSync(org)).toBe(200);
    return { org, loadId };
  }

  async function link(org: { access_token: string }, loadId: string, vehicle = 'veh-samsara-1') {
    return request(app)
      .post(`/v1/loads/${loadId}/tracking/link`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ vehicle_external_id: vehicle });
  }

  async function evaluate(org: { access_token: string }, loadId: string) {
    const res = await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(200);
    return res.body.data as {
      tracking_status: string;
      eta_usable: boolean;
      alerts: Array<{ type: string; severity: string; message: string }>;
    };
  }

  async function agePositions(orgId: string, minutes: number): Promise<void> {
    await query(
      `UPDATE tracking_positions SET recorded_at = now() - ($2 || ' minutes')::interval WHERE organization_id = $1`,
      [orgId, String(minutes)],
    );
  }

  async function loginAs(
    org: Awaited<ReturnType<typeof registerOrg>>,
    role: string,
  ): Promise<string> {
    const email = uniqueEmail(role.toLowerCase().replace(/[^a-z]/g, ''));
    const created = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        email,
        password: 'correct-horse-battery-staple-1',
        first_name: role,
        last_name: 'User',
        role,
      });
    expect(created.status).toBe(201);
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email, password: 'correct-horse-battery-staple-1' });
    return login.body.tokens.access_token as string;
  }

  async function seedFleet(
    orgId: string,
  ): Promise<{ driverId: string; truckId: string; trailerId: string }> {
    const driver = await queryOne<{ id: string }>(
      `INSERT INTO drivers (organization_id, first_name, last_name, status)
       VALUES ($1, 'Ada', 'Driver', 'active') RETURNING id`,
      [orgId],
    );
    const truck = await queryOne<{ id: string }>(
      `INSERT INTO trucks (organization_id, unit_number, status) VALUES ($1, '101', 'active') RETURNING id`,
      [orgId],
    );
    const trailer = await queryOne<{ id: string }>(
      `INSERT INTO trailers (organization_id, unit_number, trailer_type, status)
       VALUES ($1, 'T-1', 'dry van', 'active') RETURNING id`,
      [orgId],
    );
    return { driverId: driver!.id, truckId: truck!.id, trailerId: trailer!.id };
  }

  async function seedApprovedLoad(orgId: string): Promise<string> {
    const { loadId } = await seedDeliveredLoad(orgId);
    await query(`UPDATE loads SET status = 'approved' WHERE id = $1`, [loadId]);
    return loadId;
  }

  it('missing GPS data: an empty provider response is a successful run with 0 positions', async () => {
    const org = await registerOrg('rel-empty');
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    stub.setVehicles([]);
    try {
      const res = await request(app)
        .post('/v1/tracking/connections/samsara/sync')
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({});
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('succeeded');
      expect(res.body.data.positions_stored).toBe(0);
      const connection = await queryOne<{ status: string }>(
        `SELECT status FROM tracking_connections WHERE organization_id = $1`,
        [org.organization_id],
      );
      expect(connection!.status).toBe('connected');
    } finally {
      stub.setVehicles([
        {
          id: 'veh-samsara-1',
          name: 'Unit 101',
          location: {
            latitude: 32.7767,
            longitude: -96.797,
            heading: 90,
            speed: 55,
            time: new Date().toISOString(),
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
            time: new Date().toISOString(),
          },
        },
      ]);
    }
  });

  it('missing GPS data: a linked load with no positions opens a no_data alert', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await query(`DELETE FROM tracking_positions WHERE organization_id = $1`, [org.organization_id]);
    const result = await evaluate(org, loadId);
    expect(result.tracking_status).toBe('exception');
    const alert = result.alerts.find((a) => a.type === 'no_data');
    expect(alert).toBeDefined();
    expect(alert!.message).toMatch(/No tracking data/);
  });

  it('delayed updates: a 45-minute-old position makes the ETA unusable (eta_stale, never delay)', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 45);
    const pastEta = new Date(Date.now() - 90 * 60000).toISOString();
    await query(
      `UPDATE load_tracking SET eta_at = $2, eta_source = 'provider' WHERE organization_id = $1 AND load_id = $3`,
      [org.organization_id, pastEta, loadId],
    );
    const result = await evaluate(org, loadId);
    expect(result.eta_usable).toBe(false);
    expect(result.alerts.map((a) => a.type)).toContain('eta_stale');
    expect(result.alerts.map((a) => a.type)).not.toContain('delay');
  });

  it('delayed updates: a 90-minute-old position opens a warning missing_checkin', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 90);
    const result = await evaluate(org, loadId);
    const alert = result.alerts.find((a) => a.type === 'missing_checkin');
    expect(alert).toBeDefined();
    expect(alert!.severity).toBe('warning');
  });

  it('incorrect ETAs: a past manual ETA with a fresh position opens a warning delay', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    const pastEta = new Date(Date.now() - 90 * 60000).toISOString();
    const eta = await request(app)
      .post(`/v1/loads/${loadId}/tracking/eta`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ eta_at: pastEta });
    expect(eta.status).toBe(200);
    const result = await evaluate(org, loadId);
    expect(result.eta_usable).toBe(true);
    const alert = result.alerts.find((a) => a.type === 'delay');
    expect(alert).toBeDefined();
    expect(alert!.severity).toBe('warning');
  });

  it('incorrect ETAs: an ETA 150 minutes past opens a critical delay', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    const pastEta = new Date(Date.now() - 150 * 60000).toISOString();
    await request(app)
      .post(`/v1/loads/${loadId}/tracking/eta`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ eta_at: pastEta });
    const result = await evaluate(org, loadId);
    const alert = result.alerts.find((a) => a.type === 'delay');
    expect(alert).toBeDefined();
    expect(alert!.severity).toBe('critical');
  });

  it('communication failures: a provider 500 fails the run but keeps the connection', async () => {
    const org = await registerOrg('rel-500');
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    // Fail all three in-call attempts (fetchWithRetry retries 500s),
    // so the run itself fails.
    stub.setFailNextCount(500, 3);
    const res = await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('failed');
    const connection = await queryOne<{ status: string }>(
      `SELECT status FROM tracking_connections WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(connection!.status).toBe('connected');
  });

  it('communication failures: a provider 401 marks the connection needs_reauth', async () => {
    const org = await registerOrg('rel-401');
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    stub.setFailNext(401);
    const res = await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('failed');
    const connection = await queryOne<{ status: string }>(
      `SELECT status FROM tracking_connections WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(connection!.status).toBe('needs_reauth');
  });

  it('communication failures: a provider 429 fails the run but keeps the connection', async () => {
    const org = await registerOrg('rel-429');
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    // Fail all three in-call attempts (fetchWithRetry retries 429s),
    // so the run itself fails.
    stub.setFailNextCount(429, 3);
    const res = await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('failed');
    const connection = await queryOne<{ status: string }>(
      `SELECT status FROM tracking_connections WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(connection!.status).toBe('connected');
  });

  it('duplicate events: syncing twice stores each position once', async () => {
    const org = await registerOrg('rel-dupe-sync');
    expect(await connectAndSync(org)).toBe(200);
    const first = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM tracking_positions WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(first[0].n).toBe('2');
    expect(await connectAndSync(org)).toBe(200);
    const second = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM tracking_positions WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(second[0].n).toBe('2');
  });

  it('duplicate events: evaluating twice opens one alert, never a duplicate', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 90);
    await evaluate(org, loadId);
    const result = await evaluate(org, loadId);
    expect(result.alerts).toHaveLength(1);
    const rows = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM tracking_alerts WHERE organization_id = $1 AND load_id = $2 AND type = 'missing_checkin'`,
      [org.organization_id, loadId],
    );
    expect(rows[0].n).toBe('1');
  });

  it('unauthorized dispatch actions: a Safety user cannot create or approve dispatch', async () => {
    const org = await registerOrg('rel-dsp-403');
    const fleet = await seedFleet(org.organization_id);
    const loadId = await seedApprovedLoad(org.organization_id);
    const safety = await loginAs(org, 'Safety');
    const res = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${safety}`)
      .send({
        load_id: loadId,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
      });
    expect(res.status).toBe(403);
    // Unauthenticated is refused outright.
    const anon = await request(app).post('/v1/dispatch/assignments').send({
      load_id: loadId,
      driver_id: fleet.driverId,
      truck_id: fleet.truckId,
      trailer_id: fleet.trailerId,
    });
    expect(anon.status).toBe(401);
    // A cross-tenant owner sees nothing of the assignment.
    const created = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
      });
    expect(created.status).toBe(201);
    const other = await registerOrg('rel-dsp-other');
    const cross = await request(app)
      .get(`/v1/dispatch/assignments/${created.body.data.id}`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(cross.status).toBe(404);
  });

  it('escalation policies: a 300-minute-old position escalates missing_checkin to critical', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 300);
    const result = await evaluate(org, loadId);
    const alert = result.alerts.find((a) => a.type === 'missing_checkin');
    expect(alert).toBeDefined();
    expect(alert!.severity).toBe('critical');
  });

  it('escalation policies: a delivered load resolves its open alerts', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 90);
    const first = await evaluate(org, loadId);
    expect(first.alerts).toHaveLength(1);
    await query(`UPDATE loads SET status = 'delivered' WHERE id = $1`, [loadId]);
    const second = await evaluate(org, loadId);
    expect(second.alerts).toEqual([]);
    // The tracking status follows the load: delivered, with no open alerts.
    expect(second.tracking_status).toBe('delivered');
    const rows = await query<{ status: string }>(
      `SELECT status FROM tracking_alerts WHERE organization_id = $1 AND load_id = $2`,
      [org.organization_id, loadId],
    );
    expect(rows.every((r) => r.status === 'resolved')).toBe(true);
  });

  it('escalation policies: a load with no ETA never gets a delay alert', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    const result = await evaluate(org, loadId);
    expect(result.alerts.map((a) => a.type)).not.toContain('delay');
    expect(result.alerts.map((a) => a.type)).not.toContain('eta_stale');
  });
});

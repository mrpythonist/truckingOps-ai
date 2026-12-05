import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { query } from '../src/db';
import { app, closeTestResources, registerOrg, seedDeliveredLoad } from './helpers';
import { startTrackingStub, type TrackingStub } from './trackingStub';

/**
 * Load Tracking Agent (v0.7.1): link a load to a provider vehicle,
 * evaluate missing check-ins / stale ETAs / delays, alert lifecycle.
 * All provider traffic goes to the local stub server — no live
 * Samsara or Motive account. Stale positions are made stale by moving
 * recorded_at back with SQL (the stub reports "now" by default).
 */

describe('load tracking agent', () => {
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

  async function seedTrackedLoad(status = 'in_transit'): Promise<{
    org: Awaited<ReturnType<typeof registerOrg>>;
    loadId: string;
  }> {
    const org = await registerOrg(`trk-load-${status}-${Date.now()}`);
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE loads SET status = $2 WHERE id = $1`, [loadId, status]);
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    return { org, loadId };
  }

  async function link(org: { access_token: string }, loadId: string, vehicle = 'veh-samsara-1') {
    return request(app)
      .post(`/v1/loads/${loadId}/tracking/link`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ vehicle_external_id: vehicle });
  }

  async function agePositions(orgId: string, minutes: number): Promise<void> {
    await query(
      `UPDATE tracking_positions SET recorded_at = now() - ($2 || ' minutes')::interval WHERE organization_id = $1`,
      [orgId, String(minutes)],
    );
  }

  it('linking a vehicle with data starts monitoring', async () => {
    const { org, loadId } = await seedTrackedLoad();
    const res = await link(org, loadId);
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('monitoring');
    expect(res.body.data.vehicle_external_id).toBe('veh-samsara-1');
    const get = await request(app)
      .get(`/v1/loads/${loadId}/tracking`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(get.status).toBe(200);
    expect(get.body.data.latest_position.latitude).toBe(32.7767);
    expect(get.body.data.open_alerts).toEqual([]);
  });

  it('linking a vehicle with no data is a 409, not pretend monitoring', async () => {
    const { org, loadId } = await seedTrackedLoad();
    const res = await link(org, loadId, 'veh-unknown');
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/No tracking data/);
  });

  it('linking a draft load is refused', async () => {
    const org = await registerOrg('trk-draft');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE loads SET status = 'draft' WHERE id = $1`, [loadId]);
    await request(app)
      .post('/v1/tracking/connections/samsara/connect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ api_key: 'stub-tracking-token' });
    await request(app)
      .post('/v1/tracking/connections/samsara/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const res = await link(org, loadId);
    expect(res.status).toBe(409);
  });

  it('a fresh position evaluates clean with no ETA invented', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    const res = await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.data.tracking_status).toBe('monitoring');
    expect(res.body.data.eta_at).toBeNull();
    expect(res.body.data.eta_source).toBe('none');
    expect(res.body.data.eta_usable).toBe(false);
    expect(res.body.data.alerts).toEqual([]);
  });

  it('a stale position opens one missing_checkin alert, never a duplicate', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 90);
    const first = await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(first.body.data.tracking_status).toBe('exception');
    expect(first.body.data.alerts).toHaveLength(1);
    expect(first.body.data.alerts[0].type).toBe('missing_checkin');
    expect(first.body.data.alerts[0].message).toMatch(/No location update/);
    expect(first.body.data.alerts[0].message).toMatch(/minutes/);
    const second = await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(second.body.data.alerts).toHaveLength(1);
    const rows = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM tracking_alerts WHERE organization_id = $1 AND type = 'missing_checkin'`,
      [org.organization_id],
    );
    expect(rows[0].n).toBe('1');
  });

  it('a manual ETA in the past opens a delay alert', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    const pastEta = new Date(Date.now() - 90 * 60000).toISOString();
    const eta = await request(app)
      .post(`/v1/loads/${loadId}/tracking/eta`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ eta_at: pastEta });
    expect(eta.status).toBe(200);
    expect(eta.body.data.eta_source).toBe('manual');
    const res = await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.body.data.eta_usable).toBe(true);
    const delay = res.body.data.alerts.find((a: { type: string }) => a.type === 'delay');
    expect(delay).toBeDefined();
    expect(delay.message).toMatch(/minutes past its ETA/);
  });

  it('a stale provider ETA opens eta_stale, never a delay', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 90);
    const pastEta = new Date(Date.now() - 90 * 60000).toISOString();
    await query(
      `UPDATE load_tracking SET eta_at = $2, eta_source = 'provider' WHERE organization_id = $1 AND load_id = (SELECT id FROM loads WHERE id = $3)`,
      [org.organization_id, pastEta, loadId],
    );
    const res = await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.body.data.eta_usable).toBe(false);
    const types = res.body.data.alerts.map((a: { type: string }) => a.type);
    expect(types).toContain('eta_stale');
    expect(types).not.toContain('delay');
  });

  it('acknowledge then resolve closes an alert; a fresh position clears it', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 90);
    const evaluated = await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const alertId = evaluated.body.data.alerts[0].id as string;
    const ack = await request(app)
      .post(`/v1/tracking/alerts/${alertId}/acknowledge`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(ack.status).toBe(200);
    expect(ack.body.data.status).toBe('acknowledged');
    const resolved = await request(app)
      .post(`/v1/tracking/alerts/${alertId}/resolve`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe('resolved');
    // A fresh position + re-evaluate keeps it resolved (no new alert).
    await agePositions(org.organization_id, -90);
    const reevaluated = await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(reevaluated.body.data.alerts).toEqual([]);
  });

  it('a delivered load resolves its open alerts', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 90);
    await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    await query(`UPDATE loads SET status = 'delivered' WHERE id = $1`, [loadId]);
    const res = await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.body.data.tracking_status).toBe('delivered');
    expect(res.body.data.alerts).toEqual([]);
    const open = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM tracking_alerts WHERE organization_id = $1 AND status IN ('open', 'acknowledged')`,
      [org.organization_id],
    );
    expect(open[0].n).toBe('0');
  });

  it('tracking history lists alert events', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    await agePositions(org.organization_id, 90);
    await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const events = await request(app)
      .get(`/v1/loads/${loadId}/tracking/events`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(events.status).toBe(200);
    expect(events.body.data.length).toBeGreaterThanOrEqual(1);
    expect(events.body.data[0].event_type).toBe('alert_missing_checkin');
  });

  it('another organization cannot read or evaluate this load tracking', async () => {
    const { org, loadId } = await seedTrackedLoad();
    await link(org, loadId);
    const other = await registerOrg('trk-other');
    const get = await request(app)
      .get(`/v1/loads/${loadId}/tracking`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(get.status).toBe(404);
    const evaluate = await request(app)
      .post(`/v1/loads/${loadId}/tracking/evaluate`)
      .set('Authorization', `Bearer ${other.access_token}`)
      .send({});
    expect(evaluate.status).toBe(404);
  });
});

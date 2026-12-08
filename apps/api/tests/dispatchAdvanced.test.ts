import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { query, queryOne } from '../src/db';
import { app, closeTestResources, registerOrg, seedDeliveredLoad, type TestOrg } from './helpers';

/**
 * Advanced Dispatch Operations (Phase 11, v1.3.0): configurable
 * scoring profiles, profile-aware recommendations with a score
 * breakdown, and operational conflict detection. Dispatch still
 * requires human approval — nothing here dispatches a load.
 */
describe('advanced dispatch operations', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  async function seedFleet(orgId: string, withTrailer = true): Promise<{
    driverId: string;
    truckId: string;
    trailerId: string | null;
  }> {
    const driver = await queryOne<{ id: string }>(
      `INSERT INTO drivers (organization_id, first_name, last_name, status)
       VALUES ($1, 'Ada', 'Driver', 'active') RETURNING id`,
      [orgId],
    );
    const truck = await queryOne<{ id: string }>(
      `INSERT INTO trucks (organization_id, unit_number, status)
       VALUES ($1, '101', 'active') RETURNING id`,
      [orgId],
    );
    let trailerId: string | null = null;
    if (withTrailer) {
      const trailer = await queryOne<{ id: string }>(
        `INSERT INTO trailers (organization_id, unit_number, trailer_type, status)
         VALUES ($1, 'T-1', 'dry van', 'active') RETURNING id`,
        [orgId],
      );
      trailerId = trailer!.id;
    }
    return { driverId: driver!.id, truckId: truck!.id, trailerId };
  }

  async function seedApprovedLoad(orgId: string): Promise<string> {
    const { loadId } = await seedDeliveredLoad(orgId);
    await query(
      `UPDATE loads SET status = 'approved', equipment_type = 'dry van',
         pickup_date = '2026-12-10T08:00:00Z', delivery_date = '2026-12-11T17:00:00Z'
       WHERE id = $1`,
      [loadId],
    );
    return loadId;
  }

  /** A live (dispatched) load for the driver/truck, in the given window. */
  async function seedLiveLoad(
    orgId: string,
    driverId: string,
    truckId: string,
    pickup: string,
    delivery: string,
    equipment = 'dry van',
  ): Promise<string> {
    const { loadId } = await seedDeliveredLoad(orgId);
    await query(
      `UPDATE loads SET status = 'dispatched', driver_id = $2, truck_id = $3,
         equipment_type = $4, pickup_date = $5, delivery_date = $6 WHERE id = $1`,
      [loadId, driverId, truckId, equipment, pickup, delivery],
    );
    return loadId;
  }

  it('a fresh organization gets the default profile; updating it persists', async () => {
    const org = await registerOrg('dsp-prof');
    const fresh = await request(app)
      .get('/v1/dispatch/profile')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(fresh.status).toBe(200);
    expect(fresh.body.data.is_default).toBe(true);
    expect(fresh.body.data.live_load_penalty).toBe(10);
    expect(fresh.body.data.no_trailer_penalty).toBe(10);
    expect(fresh.body.data.max_live_loads_per_driver).toBe(3);
    expect(fresh.body.data.require_trailer).toBe(false);
    expect(fresh.body.data.max_recommendations).toBe(5);

    const updated = await request(app)
      .put('/v1/dispatch/profile')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ live_load_penalty: 25, require_trailer: true, max_recommendations: 3 });
    expect(updated.status).toBe(200);
    expect(updated.body.data.is_default).toBe(false);
    expect(updated.body.data.live_load_penalty).toBe(25);
    expect(updated.body.data.require_trailer).toBe(true);
    expect(updated.body.data.max_recommendations).toBe(3);
    // Untouched knobs keep their previous values.
    expect(updated.body.data.no_trailer_penalty).toBe(10);

    const bad = await request(app)
      .put('/v1/dispatch/profile')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ live_load_penalty: 51 });
    expect(bad.status).toBe(400);

    const anon = await request(app).get('/v1/dispatch/profile');
    expect(anon.status).toBe(401);
  });

  it('advanced recommendations use the profile penalties and show the breakdown', async () => {
    const org = await registerOrg('dsp-adv');
    const fleet = await seedFleet(org.organization_id);
    const loadId = await seedApprovedLoad(org.organization_id);
    // One live load for the same driver+truck, in a non-overlapping
    // window, so the combination stays available but carries workload.
    await seedLiveLoad(
      org.organization_id,
      fleet.driverId,
      fleet.truckId,
      '2026-12-01T08:00:00Z',
      '2026-12-02T17:00:00Z',
    );

    // Default profile: 10 per live load, capped at 3; driver+truck each
    // carry 1 live load, so 100 - 10*2 = 80.
    const base = await request(app)
      .get(`/v1/dispatch/recommendations/${loadId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(base.status).toBe(200);
    expect(base.body.data.recommendations[0].score).toBe(80);
    expect(base.body.data.recommendations[0].score_breakdown).toEqual({
      base: 100,
      workload_penalty: 20,
      equipment_penalty: 0,
    });

    // Profile: 50 per live load, capped at 1 live load counted.
    await request(app)
      .put('/v1/dispatch/profile')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ live_load_penalty: 50, max_live_loads_per_driver: 1 });
    const advanced = await request(app)
      .get(`/v1/dispatch/recommendations/${loadId}/advanced`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(advanced.status).toBe(200);
    expect(advanced.body.data.profile.is_default).toBe(false);
    expect(advanced.body.data.recommendations[0].score).toBe(50);
    expect(advanced.body.data.recommendations[0].score_breakdown).toEqual({
      base: 100,
      workload_penalty: 50,
      equipment_penalty: 0,
    });
    // The base endpoint now uses the same profile.
    const baseAgain = await request(app)
      .get(`/v1/dispatch/recommendations/${loadId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(baseAgain.body.data.recommendations[0].score).toBe(50);
  });

  it('require_trailer excludes the no-trailer combination instead of penalizing it', async () => {
    const org = await registerOrg('dsp-reqtrl');
    await seedFleet(org.organization_id, false);
    const loadId = await seedApprovedLoad(org.organization_id);

    const without = await request(app)
      .get(`/v1/dispatch/recommendations/${loadId}/advanced`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(without.status).toBe(200);
    expect(without.body.data.recommendations).toHaveLength(1);
    expect(without.body.data.recommendations[0].score).toBe(90);
    expect(without.body.data.recommendations[0].trailer_id).toBeNull();

    await request(app)
      .put('/v1/dispatch/profile')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ require_trailer: true });
    const withRequirement = await request(app)
      .get(`/v1/dispatch/recommendations/${loadId}/advanced`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(withRequirement.body.data.recommendations).toEqual([]);
    const excluded = withRequirement.body.data.excluded as Array<{
      kind: string;
      reasons: Array<{ code: string }>;
    }>;
    const combo = excluded.find((e) => e.kind === 'combination');
    expect(combo).toBeDefined();
    expect(combo!.reasons[0].code).toBe('no_trailer_required');
  });

  it('the conflict scan finds overlaps, expired documents, over-assignment and mismatches', async () => {
    const org = await registerOrg('dsp-conflict');
    const fleet = await seedFleet(org.organization_id);
    // Two overlapping live loads for the same driver+truck.
    const liveA = await seedLiveLoad(
      org.organization_id,
      fleet.driverId,
      fleet.truckId,
      '2026-12-10T08:00:00Z',
      '2026-12-11T17:00:00Z',
    );
    await seedLiveLoad(
      org.organization_id,
      fleet.driverId,
      fleet.truckId,
      '2026-12-10T12:00:00Z',
      '2026-12-12T17:00:00Z',
    );
    // Expired CDL on the driver of a live load.
    await query(`UPDATE drivers SET cdl_expiry = '2020-01-01' WHERE id = $1`, [fleet.driverId]);
    // Equipment mismatch on a live load: reefer load on a dry-van trailer.
    await query(
      `UPDATE loads SET equipment_type = 'reefer', trailer_id = $2 WHERE id = $1`,
      [liveA, fleet.trailerId],
    );
    // Over-assignment: the profile allows 1 live load per driver; this
    // driver carries 2.
    await request(app)
      .put('/v1/dispatch/profile')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ max_live_loads_per_driver: 1 });

    const scan = await request(app)
      .post('/v1/dispatch/conflicts/scan')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(scan.status).toBe(200);
    // 1 overlap (the load pair) + 2 expired-document (one per live load
    // of the driver) + 2 over-assignment (driver and truck each carry 2
    // live loads against a limit of 1) + 1 equipment mismatch = 6.
    expect(scan.body.data.created).toBe(6);
    const types = (scan.body.data.open as Array<{ conflict_type: string }>).map(
      (c) => c.conflict_type,
    );
    expect(types).toContain('schedule_overlap');
    expect(types).toContain('expired_document');
    expect(types).toContain('over_assignment');
    expect(types).toContain('equipment_mismatch');
    const expired = (scan.body.data.open as Array<{ conflict_type: string; details: { expired: string[] } }>).find(
      (c) => c.conflict_type === 'expired_document',
    )!;
    expect(expired.details.expired).toContain('cdl');

    // A second scan creates nothing: the scan is idempotent.
    const rescan = await request(app)
      .post('/v1/dispatch/conflicts/scan')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(rescan.body.data.created).toBe(0);
    expect(rescan.body.data.open).toHaveLength(6);

    // Resolving one works; resolving it again is a conflict.
    const toResolve = rescan.body.data.open[0] as { id: string };
    const resolved = await request(app)
      .post(`/v1/dispatch/conflicts/${toResolve.id}/resolve`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe('resolved');
    expect(resolved.body.data.resolved_at).not.toBeNull();
    const again = await request(app)
      .post(`/v1/dispatch/conflicts/${toResolve.id}/resolve`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(again.status).toBe(409);

    const openOnly = await request(app)
      .get('/v1/dispatch/conflicts?status=open')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(openOnly.body.data).toHaveLength(5);

    const unknown = await request(app)
      .post('/v1/dispatch/conflicts/00000000-0000-0000-0000-000000000000/resolve')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(unknown.status).toBe(404);
  });

  it('a clean operation scans to zero conflicts', async () => {
    const org: TestOrg = await registerOrg('dsp-clean-scan');
    const scan = await request(app)
      .post('/v1/dispatch/conflicts/scan')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(scan.status).toBe(200);
    expect(scan.body.data.created).toBe(0);
    expect(scan.body.data.open).toEqual([]);
  });
});

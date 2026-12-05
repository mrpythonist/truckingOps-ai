import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { query, queryOne } from '../src/db';
import {
  app,
  closeTestResources,
  loginWithMfaOnce,
  registerOrg,
  seedDeliveredLoad,
} from './helpers';

/**
 * Dispatch Coordination Agent (v0.7.2): availability, equipment
 * compatibility, schedule conflicts, recommendations, approval-based
 * dispatch, assignment history. No live dispatch executes without a
 * human approval in the Approval Center (MFA step-up).
 */

describe('dispatch coordination agent', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  async function seedFleet(orgId: string): Promise<{
    driverId: string;
    truckId: string;
    trailerId: string;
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
    const trailer = await queryOne<{ id: string }>(
      `INSERT INTO trailers (organization_id, unit_number, trailer_type, status)
       VALUES ($1, 'T-1', 'dry van', 'active') RETURNING id`,
      [orgId],
    );
    return { driverId: driver!.id, truckId: truck!.id, trailerId: trailer!.id };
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

  it('recommends the available combination with a full score', async () => {
    const org = await registerOrg('dsp-clean');
    const fleet = await seedFleet(org.organization_id);
    const loadId = await seedApprovedLoad(org.organization_id);
    const res = await request(app)
      .get(`/v1/dispatch/recommendations/${loadId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.recommendations).toHaveLength(1);
    const rec = res.body.data.recommendations[0];
    expect(rec.driver_id).toBe(fleet.driverId);
    expect(rec.truck_id).toBe(fleet.truckId);
    expect(rec.trailer_id).toBe(fleet.trailerId);
    expect(rec.score).toBe(100);
    expect(res.body.data.excluded).toEqual([]);
  });

  it('an expired CDL excludes the driver with the reason shown', async () => {
    const org = await registerOrg('dsp-cdl');
    const fleet = await seedFleet(org.organization_id);
    await query(`UPDATE drivers SET cdl_expiry = '2020-01-01' WHERE id = $1`, [fleet.driverId]);
    const loadId = await seedApprovedLoad(org.organization_id);
    const res = await request(app)
      .get(`/v1/dispatch/recommendations/${loadId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.body.data.recommendations).toEqual([]);
    const excluded = res.body.data.excluded.find((e: { kind: string }) => e.kind === 'driver');
    expect(excluded.reasons[0].code).toBe('cdl_expired');
  });

  it('an overlapping live load excludes the driver (schedule conflict)', async () => {
    const org = await registerOrg('dsp-conflict');
    const fleet = await seedFleet(org.organization_id);
    const loadId = await seedApprovedLoad(org.organization_id);
    // A second approved load, dispatched to the same driver, overlapping.
    const { loadId: otherId } = await seedDeliveredLoad(org.organization_id);
    await query(
      `UPDATE loads SET status = 'dispatched', driver_id = $2, truck_id = $3,
         pickup_date = '2026-12-10T09:00:00Z', delivery_date = '2026-12-10T18:00:00Z'
       WHERE id = $1`,
      [otherId, fleet.driverId, fleet.truckId],
    );
    const res = await request(app)
      .get(`/v1/dispatch/recommendations/${loadId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.body.data.recommendations).toEqual([]);
    const excluded = res.body.data.excluded.filter((e: { kind: string }) => e.kind === 'driver');
    expect(excluded[0].reasons[0].code).toBe('schedule_conflict');
  });

  it('a reefer trailer cannot carry a dry-van load', async () => {
    const org = await registerOrg('dsp-equip');
    const fleet = await seedFleet(org.organization_id);
    await query(`UPDATE trailers SET trailer_type = 'reefer' WHERE id = $1`, [fleet.trailerId]);
    const loadId = await seedApprovedLoad(org.organization_id);
    const res = await request(app)
      .get(`/v1/dispatch/recommendations/${loadId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.body.data.recommendations).toHaveLength(1);
    expect(res.body.data.recommendations[0].trailer_id).toBeNull();
    const combo = res.body.data.excluded.find((e: { kind: string }) => e.kind === 'combination');
    expect(combo.reasons[0].code).toBe('equipment_mismatch');
  });

  it('a draft load gets no recommendations', async () => {
    const org = await registerOrg('dsp-draft');
    await seedFleet(org.organization_id);
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE loads SET status = 'draft' WHERE id = $1`, [loadId]);
    const res = await request(app)
      .get(`/v1/dispatch/recommendations/${loadId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(409);
  });

  it('creating an assignment records it with instructions and history', async () => {
    const org = await registerOrg('dsp-create');
    const fleet = await seedFleet(org.organization_id);
    const loadId = await seedApprovedLoad(org.organization_id);
    const res = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
        recommended_by: 'dispatch_agent',
      });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('recommended');
    expect(res.body.data.score).toBe(100);
    expect(res.body.data.instructions).toMatch(/Dispatch LD-/);
    expect(res.body.data.instructions).toMatch(/Ada Driver/);
    const detail = await request(app)
      .get(`/v1/dispatch/assignments/${res.body.data.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(detail.body.data.events).toHaveLength(1);
    expect(detail.body.data.events[0].event_type).toBe('recommended');
    // A second live assignment for the same load is refused.
    const second = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
      });
    expect(second.status).toBe(409);
    // The load is still approved: nothing dispatched without approval.
    const load = await queryOne<{ status: string }>(`SELECT status FROM loads WHERE id = $1`, [
      loadId,
    ]);
    expect(load!.status).toBe('approved');
  });

  it('an unavailable combination cannot be created', async () => {
    const org = await registerOrg('dsp-unavail');
    const fleet = await seedFleet(org.organization_id);
    await query(`UPDATE trucks SET status = 'maintenance' WHERE id = $1`, [fleet.truckId]);
    const loadId = await seedApprovedLoad(org.organization_id);
    const res = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
      });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/not available/);
  });

  it('approval dispatches the load; rejection rejects the assignment', async () => {
    const org = await registerOrg('dsp-approve');
    const fleet = await seedFleet(org.organization_id);
    const loadId = await seedApprovedLoad(org.organization_id);
    const created = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
      });
    const assignmentId = created.body.data.id as string;
    const requested = await request(app)
      .post(`/v1/dispatch/assignments/${assignmentId}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(requested.status).toBe(200);
    expect(requested.body.data.assignment.status).toBe('pending_approval');
    const approvalId = requested.body.data.approval_id as string;

    // No MFA: the decide is refused.
    const noMfa = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ decision: 'approved' });
    expect(noMfa.status).toBe(403);

    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const decided = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'approved' });
    expect(decided.status).toBe(200);
    const assignment = await queryOne<{ status: string; dispatched_at: string | null }>(
      `SELECT status, dispatched_at FROM dispatch_assignments WHERE id = $1`,
      [assignmentId],
    );
    expect(assignment!.status).toBe('dispatched');
    expect(assignment!.dispatched_at).not.toBeNull();
    const load = await queryOne<{ status: string; driver_id: string; truck_id: string }>(
      `SELECT status, driver_id, truck_id FROM loads WHERE id = $1`,
      [loadId],
    );
    expect(load!.status).toBe('dispatched');
    expect(load!.driver_id).toBe(fleet.driverId);
    expect(load!.truck_id).toBe(fleet.truckId);

    // A second assignment for another load, rejected in the center.
    // Different dates: the first load is dispatched to the same driver
    // over Dec 10-11, so Dec 15-16 avoids a schedule conflict.
    const loadId2 = await seedApprovedLoad(org.organization_id);
    await query(
      `UPDATE loads SET pickup_date = '2026-12-15T08:00:00Z', delivery_date = '2026-12-16T17:00:00Z' WHERE id = $1`,
      [loadId2],
    );
    const created2 = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId2,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
      });
    const assignmentId2 = created2.body.data.id as string;
    await request(app)
      .post(`/v1/dispatch/assignments/${assignmentId2}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const list = await request(app)
      .get('/v1/approvals?subject_type=dispatch_assignment&status=pending')
      .set('Authorization', `Bearer ${mfaToken}`);
    const approval2 = (list.body.data as Array<{ id: string; subject_id: string }>).find(
      (a) => a.subject_id === assignmentId2,
    );
    const rejected = await request(app)
      .post(`/v1/approvals/${approval2!.id}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'rejected', note: 'Driver unavailable after all.' });
    expect(rejected.status).toBe(200);
    const assignment2 = await queryOne<{ status: string }>(
      `SELECT status FROM dispatch_assignments WHERE id = $1`,
      [assignmentId2],
    );
    expect(assignment2!.status).toBe('rejected');
    const exception = await queryOne<{ id: string }>(
      `SELECT id FROM exceptions WHERE organization_id = $1 AND load_id = $2 AND type = 'approval_rejected'`,
      [org.organization_id, loadId2],
    );
    expect(exception).not.toBeNull();
    const load2 = await queryOne<{ status: string }>(`SELECT status FROM loads WHERE id = $1`, [
      loadId2,
    ]);
    expect(load2!.status).toBe('approved');
  });

  it('an edited decision on a dispatch approval is refused', async () => {
    const org = await registerOrg('dsp-edited');
    const fleet = await seedFleet(org.organization_id);
    const loadId = await seedApprovedLoad(org.organization_id);
    const created = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
      });
    const requested = await request(app)
      .post(`/v1/dispatch/assignments/${created.body.data.id}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const res = await request(app)
      .post(`/v1/approvals/${requested.body.data.approval_id}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'edited', edits: { driver_id: fleet.driverId } });
    expect(res.status).toBe(400);
  });

  it('cancelling a recommended assignment frees the load', async () => {
    const org = await registerOrg('dsp-cancel');
    const fleet = await seedFleet(org.organization_id);
    const loadId = await seedApprovedLoad(org.organization_id);
    const created = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
      });
    const cancelled = await request(app)
      .post(`/v1/dispatch/assignments/${created.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');
    const recreated = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
      });
    expect(recreated.status).toBe(201);
  });

  it('another organization cannot see assignments', async () => {
    const org = await registerOrg('dsp-iso-a');
    const fleet = await seedFleet(org.organization_id);
    const loadId = await seedApprovedLoad(org.organization_id);
    const created = await request(app)
      .post('/v1/dispatch/assignments')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId,
        driver_id: fleet.driverId,
        truck_id: fleet.truckId,
        trailer_id: fleet.trailerId,
      });
    const other = await registerOrg('dsp-iso-b');
    const res = await request(app)
      .get(`/v1/dispatch/assignments/${created.body.data.id}`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(res.status).toBe(404);
  });
});

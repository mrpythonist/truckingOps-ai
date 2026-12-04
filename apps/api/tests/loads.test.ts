import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg } from './helpers';
import { query, queryOne } from '../src/db';

async function seedParty(
  orgId: string,
): Promise<{ brokerId: string; driverId: string; truckId: string }> {
  const broker = await queryOne<{ id: string }>(
    `INSERT INTO brokers (organization_id, name, mc_number) VALUES ($1, 'ACME Freight Brokers LLC', 'MC-123456') RETURNING id`,
    [orgId],
  );
  const driver = await queryOne<{ id: string }>(
    `INSERT INTO drivers (organization_id, first_name, last_name) VALUES ($1, 'Sam', 'Driver') RETURNING id`,
    [orgId],
  );
  const truck = await queryOne<{ id: string }>(
    `INSERT INTO trucks (organization_id, unit_number) VALUES ($1, 'T-100') RETURNING id`,
    [orgId],
  );
  return { brokerId: broker!.id, driverId: driver!.id, truckId: truck!.id };
}

const LOAD_BODY = (overrides: Record<string, unknown> = {}) => ({
  load_number: 'LD-1001',
  equipment_type: 'Dry Van 53ft',
  commodity: 'Paper products',
  weight_lbs: 42000,
  pieces: 22,
  pickup: { city: 'Dallas', state: 'TX', date: '2026-12-10', time: '08:00' },
  delivery: { city: 'Atlanta', state: 'GA', date: '2026-12-12', time: '14:00' },
  line_haul_cents: 245000,
  fuel_surcharge_cents: 15000,
  total_rate_cents: 260000,
  payment_terms_days: 30,
  ...overrides,
});

describe('load management', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('creates a load with stops and a rate confirmation, then reads it back', async () => {
    const org = await registerOrg('loads-create');
    const party = await seedParty(org.organization_id);
    const res = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(
        LOAD_BODY({
          broker_id: party.brokerId,
          driver_id: party.driverId,
          truck_id: party.truckId,
        }),
      );
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('draft');
    expect(res.body.data.broker_name).toBe('ACME Freight Brokers LLC');
    expect(res.body.data.driver_name).toBe('Sam Driver');
    expect(res.body.data.truck_unit_number).toBe('T-100');
    const detail = await request(app)
      .get(`/v1/loads/${res.body.data.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.stops).toHaveLength(2);
    expect(detail.body.data.stops[0].stop_type).toBe('delivery');
    expect(detail.body.data.stops[1].stop_type).toBe('pickup');
    expect(detail.body.data.rate_confirmation.total_rate_cents).toBe(260000);
    expect(detail.body.data.rate_confirmation.version).toBe(1);
    expect(detail.body.data.documents).toEqual([]);
  });

  it('rejects unknown associations, wrong dates, and mismatched rates', async () => {
    const org = await registerOrg('loads-invalid');
    const unknown = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(LOAD_BODY({ broker_id: randomUUID() }));
    expect(unknown.status).toBe(400);
    const wrongDates = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(
        LOAD_BODY({
          pickup: { city: 'Dallas', state: 'TX', date: '2026-12-12', time: '08:00' },
          delivery: { city: 'Atlanta', state: 'GA', date: '2026-12-10', time: '14:00' },
        }),
      );
    expect(wrongDates.status).toBe(400);
    const badRate = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(LOAD_BODY({ total_rate_cents: 259999 }));
    expect(badRate.status).toBe(400);
    const missingTotal = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(LOAD_BODY({ total_rate_cents: undefined, line_haul_cents: 245000 }));
    expect(missingTotal.status).toBe(400);
  });

  it('lists and filters loads', async () => {
    const org = await registerOrg('loads-list');
    const party = await seedParty(org.organization_id);
    const a = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(LOAD_BODY({ load_number: 'LD-2001', broker_id: party.brokerId }));
    expect(a.status).toBe(201);
    const b = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(LOAD_BODY({ load_number: 'LD-2002', commodity: 'Auto parts' }));
    expect(b.status).toBe(201);
    const all = await request(app)
      .get('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(all.body.pagination.total).toBe(2);
    const byNumber = await request(app)
      .get('/v1/loads?load_number=2001')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(byNumber.body.pagination.total).toBe(1);
    expect(byNumber.body.data[0].load_number).toBe('LD-2001');
    const bySearch = await request(app)
      .get('/v1/loads?search=auto%20parts')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(bySearch.body.pagination.total).toBe(1);
    const byStatus = await request(app)
      .get('/v1/loads?status=approved')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(byStatus.body.pagination.total).toBe(0);
    const byBroker = await request(app)
      .get(`/v1/loads?broker_id=${party.brokerId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(byBroker.body.pagination.total).toBe(1);
  });

  it('edits a draft load and records the change in history', async () => {
    const org = await registerOrg('loads-edit');
    const party = await seedParty(org.organization_id);
    const created = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(LOAD_BODY({ broker_id: party.brokerId }));
    const id = created.body.data.id as string;
    const patched = await request(app)
      .patch(`/v1/loads/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ commodity: 'Beverages', driver_id: party.driverId });
    expect(patched.status).toBe(200);
    expect(patched.body.data.commodity).toBe('Beverages');
    expect(patched.body.data.driver_name).toBe('Sam Driver');
    const activity = await request(app)
      .get(`/v1/loads/${id}/activity`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(activity.status).toBe(200);
    const actions = (activity.body.data.audit as Array<{ action: string }>).map((a) => a.action);
    expect(actions).toContain('load.created');
    expect(actions).toContain('load.updated');
  });

  it('refuses to edit an approved load directly', async () => {
    const org = await registerOrg('loads-edit-approved');
    const inserted = await queryOne<{ id: string }>(
      `INSERT INTO loads (organization_id, load_number, status, idempotency_key)
       VALUES ($1, 'LD-3001', 'approved', $2) RETURNING id`,
      [org.organization_id, `manual-${randomUUID()}`],
    );
    const res = await request(app)
      .patch(`/v1/loads/${inserted!.id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ commodity: 'Beverages' });
    expect(res.status).toBe(409);
  });

  it('moves loads through the dispatch lifecycle, but never approves via the status endpoint', async () => {
    const org = await registerOrg('loads-status');
    const created = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(LOAD_BODY());
    const id = created.body.data.id as string;
    const toPending = await request(app)
      .post(`/v1/loads/${id}/status`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ status: 'pending_approval' });
    expect(toPending.status).toBe(200);
    expect(toPending.body.data.status).toBe('pending_approval');
    const approve = await request(app)
      .post(`/v1/loads/${id}/status`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ status: 'approved' });
    expect(approve.status).toBe(409);
    expect(JSON.stringify(approve.body)).toContain('approval center');
    const invalid = await request(app)
      .post(`/v1/loads/${id}/status`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ status: 'delivered' });
    expect(invalid.status).toBe(409);
    // Drive an approved load through dispatch (seeded as approved).
    const approved = await queryOne<{ id: string }>(
      `INSERT INTO loads (organization_id, load_number, status, idempotency_key)
       VALUES ($1, 'LD-3002', 'approved', $2) RETURNING id`,
      [org.organization_id, `manual-${randomUUID()}`],
    );
    for (const next of ['dispatched', 'picked_up', 'in_transit', 'delivered', 'invoiced', 'paid']) {
      const step = await request(app)
        .post(`/v1/loads/${approved!.id}/status`)
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({ status: next });
      expect(step.status, `transition to ${next}`).toBe(200);
      expect(step.body.data.status).toBe(next);
    }
  });

  it('cancels a draft load and its running workflow executions', async () => {
    const org = await registerOrg('loads-cancel');
    const created = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(LOAD_BODY());
    const id = created.body.data.id as string;
    const workflow = await queryOne<{ id: string }>(
      `SELECT id FROM workflows WHERE key = 'load_intake'`,
    );
    await query(
      `INSERT INTO workflow_executions (organization_id, workflow_id, load_id, status)
       VALUES ($1, $2, $3, 'running')`,
      [org.organization_id, workflow!.id, id],
    );
    const cancelled = await request(app)
      .post(`/v1/loads/${id}/cancel`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');
    const execution = await queryOne<{ status: string }>(
      `SELECT status FROM workflow_executions WHERE load_id = $1`,
      [id],
    );
    expect(execution!.status).toBe('cancelled');
    const again = await request(app)
      .post(`/v1/loads/${id}/cancel`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(again.status).toBe(409);
  });

  it('manages stops and finds duplicate load numbers', async () => {
    const org = await registerOrg('loads-stops');
    const created = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(LOAD_BODY());
    const id = created.body.data.id as string;
    const stops = await request(app)
      .get(`/v1/loads/${id}/stops`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(stops.body.data).toHaveLength(2);
    const added = await request(app)
      .post(`/v1/loads/${id}/stops`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ stop_type: 'delivery', sequence: 2, city: 'Birmingham', state: 'AL' });
    expect(added.status).toBe(201);
    const dupsEmpty = await request(app)
      .get(`/v1/loads/${id}/duplicates`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(dupsEmpty.body.data).toHaveLength(0);
    await query(
      `INSERT INTO loads (organization_id, load_number, status, idempotency_key)
       VALUES ($1, 'LD-1001', 'draft', $2)`,
      [org.organization_id, `manual-${randomUUID()}`],
    );
    const dups = await request(app)
      .get(`/v1/loads/${id}/duplicates`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(dups.body.data).toHaveLength(1);
  });

  it('isolates loads between tenants', async () => {
    const orgA = await registerOrg('loads-tenant-a');
    const orgB = await registerOrg('loads-tenant-b');
    const created = await request(app)
      .post('/v1/loads')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send(LOAD_BODY());
    const id = created.body.data.id as string;
    const other = await request(app)
      .get(`/v1/loads/${id}`)
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(other.status).toBe(404);
    const list = await request(app)
      .get('/v1/loads')
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(list.body.pagination.total).toBe(0);
  });
});

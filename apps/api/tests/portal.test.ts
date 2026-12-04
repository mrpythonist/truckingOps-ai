import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';

async function loginAs(org: TestOrg, role: string): Promise<string> {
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

describe('customer portal: fleet and parties', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('creates and lists fleets, and a second tenant cannot see them', async () => {
    const orgA = await registerOrg('portal-fleet-a');
    const orgB = await registerOrg('portal-fleet-b');
    const created = await request(app)
      .post('/v1/fleets')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({ name: 'Main Fleet' });
    expect(created.status).toBe(201);
    expect(created.body.fleet.name).toBe('Main Fleet');

    const listA = await request(app)
      .get('/v1/fleets')
      .set('Authorization', `Bearer ${orgA.access_token}`);
    expect(listA.status).toBe(200);
    expect(listA.body.pagination.total).toBe(1);

    const listB = await request(app)
      .get('/v1/fleets')
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(listB.body.pagination.total).toBe(0);

    const crossGet = await request(app)
      .get(`/v1/fleets/${created.body.fleet.id}`)
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(crossGet.status).toBe(404);
  });

  it('creates trucks with fleet assignment, rejects duplicate unit numbers', async () => {
    const org = await registerOrg('portal-truck');
    const fleet = await request(app)
      .post('/v1/fleets')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: 'Fleet 1' });
    const fleetId = fleet.body.fleet.id as string;

    const truck = await request(app)
      .post('/v1/trucks')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ fleet_id: fleetId, unit_number: 'T-101', make: 'Freightliner', year: 2022 });
    expect(truck.status).toBe(201);
    expect(truck.body.truck.status).toBe('active');

    const dup = await request(app)
      .post('/v1/trucks')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ unit_number: 'T-101' });
    expect(dup.status).toBe(409);

    const badFleet = await request(app)
      .post('/v1/trucks')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ fleet_id: '00000000-0000-0000-0000-000000000000', unit_number: 'T-102' });
    expect(badFleet.status).toBe(400);

    const filtered = await request(app)
      .get('/v1/trucks?status=active')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(filtered.body.pagination.total).toBe(1);
  });

  it('patches and soft-deletes a driver; deleted rows disappear from lists', async () => {
    const org = await registerOrg('portal-driver');
    const created = await request(app)
      .post('/v1/drivers')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ first_name: 'Ana', last_name: 'Driver', cdl_state: 'TX' });
    expect(created.status).toBe(201);
    const id = created.body.driver.id as string;

    const patched = await request(app)
      .patch(`/v1/drivers/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ phone: '555-0100', status: 'on_leave' });
    expect(patched.status).toBe(200);
    expect(patched.body.driver.phone).toBe('555-0100');
    expect(patched.body.driver.status).toBe('on_leave');

    const deleted = await request(app)
      .delete(`/v1/drivers/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(deleted.status).toBe(200);
    const list = await request(app)
      .get('/v1/drivers')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.body.pagination.total).toBe(0);
    const gone = await request(app)
      .get(`/v1/drivers/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(gone.status).toBe(404);
  });

  it('creates brokers and customers, and validates input', async () => {
    const org = await registerOrg('portal-broker');
    const broker = await request(app)
      .post('/v1/brokers')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: 'Acme Brokerage', mc_number: 'MC123456', payment_terms_days: 30 });
    expect(broker.status).toBe(201);

    const badBroker = await request(app)
      .post('/v1/brokers')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: 'Bad', email: 'not-an-email' });
    expect(badBroker.status).toBe(400);

    const customer = await request(app)
      .post('/v1/customers')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: 'Direct Shipper Inc', billing_email: 'billing@shipper.example' });
    expect(customer.status).toBe(201);

    const trailers = await request(app)
      .post('/v1/trailers')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ unit_number: 'TR-55', trailer_type: 'reefer' });
    expect(trailers.status).toBe(201);
  });

  it('a Dispatcher can view but not manage fleets; a Safety user cannot create trucks', async () => {
    const org = await registerOrg('portal-rbac');
    const dispatcher = await loginAs(org, 'Dispatcher');
    const safety = await loginAs(org, 'Safety');

    const view = await request(app).get('/v1/fleets').set('Authorization', `Bearer ${dispatcher}`);
    expect(view.status).toBe(200);

    const create = await request(app)
      .post('/v1/fleets')
      .set('Authorization', `Bearer ${dispatcher}`)
      .send({ name: 'Nope' });
    expect(create.status).toBe(403);

    const truck = await request(app)
      .post('/v1/trucks')
      .set('Authorization', `Bearer ${safety}`)
      .send({ unit_number: 'T-1' });
    expect(truck.status).toBe(403);
  });
});

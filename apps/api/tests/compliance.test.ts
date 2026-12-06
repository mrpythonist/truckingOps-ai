import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources } from './helpers';
import { registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { query, queryOne } from '../src/db';

/**
 * Compliance monitoring tests (v0.8.1).
 *
 * Flags are computed from real driver/truck/trailer rows on the test
 * database. Dates are relative to today so the expiry buckets are
 * stable whenever the suite runs.
 */

function isoDaysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

async function seedDriver(
  orgId: string,
  overrides: {
    cdl_number?: string | null;
    cdl_expiry?: string | null;
    medical_cert_expiry?: string | null;
  } = {},
): Promise<string> {
  const driver = await queryOne<{ id: string }>(
    `INSERT INTO drivers (organization_id, first_name, last_name, status,
        cdl_number, cdl_state, cdl_expiry, medical_cert_expiry)
     VALUES ($1, 'Ada', 'Driver', 'active', $2, 'TX', $3, $4) RETURNING id`,
    [
      orgId,
      overrides.cdl_number === undefined ? 'CDL-12345' : overrides.cdl_number,
      overrides.cdl_expiry === undefined ? isoDaysFromNow(365) : overrides.cdl_expiry,
      overrides.medical_cert_expiry === undefined
        ? isoDaysFromNow(365)
        : overrides.medical_cert_expiry,
    ],
  );
  return driver!.id;
}

async function seedTruck(orgId: string, unit = '101'): Promise<string> {
  const truck = await queryOne<{ id: string }>(
    `INSERT INTO trucks (organization_id, unit_number, status) VALUES ($1, $2, 'active') RETURNING id`,
    [orgId, unit],
  );
  return truck!.id;
}

async function seedTrailer(orgId: string, unit = 'T-1'): Promise<string> {
  const trailer = await queryOne<{ id: string }>(
    `INSERT INTO trailers (organization_id, unit_number, trailer_type, status)
     VALUES ($1, $2, 'dry van', 'active') RETURNING id`,
    [orgId, unit],
  );
  return trailer!.id;
}

async function loginAs(org: TestOrg, role: string): Promise<{ token: string; userId: string }> {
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
  return {
    token: login.body.tokens.access_token as string,
    userId: created.body.user.id as string,
  };
}

describe('compliance monitoring', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('evaluation flags expired, expiring-soon, and missing documents with source and owner', async () => {
    const org = await registerOrg('cmp-flags');
    const safety = await loginAs(org, 'Safety');
    // Expired CDL, medical expiring in 10 days.
    await seedDriver(org.organization_id, {
      cdl_expiry: isoDaysFromNow(-5),
      medical_cert_expiry: isoDaysFromNow(10),
    });
    // No CDL number at all.
    await seedDriver(org.organization_id, { cdl_number: null, cdl_expiry: null });
    // A truck with no documents recorded at all.
    await seedTruck(org.organization_id, '101');

    const res = await request(app)
      .post('/v1/compliance/evaluate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(201);
    const evaluation = res.body.data;
    expect(evaluation.drivers_checked).toBe(2);
    expect(evaluation.trucks_checked).toBe(1);
    expect(evaluation.tasks_created).toBeGreaterThan(0);
    const states = evaluation.flags.map((f: { state: string }) => f.state).sort();
    expect(states).toContain('expired');
    expect(states).toContain('expiring_soon');
    expect(states).toContain('missing');
    // Every flag carries source, rule, timestamp, and a named owner.
    for (const flag of evaluation.flags) {
      expect(flag.source).toBeTruthy();
      expect(flag.rule).toBeTruthy();
      expect(flag.evaluated_at).toBeTruthy();
      expect(flag.owner_id).toBe(safety.userId);
    }
    // No verdict anywhere in the evaluation.
    expect(JSON.stringify(evaluation)).not.toContain('verdict');
    expect(JSON.stringify(evaluation)).not.toContain('compliant');
    // The expired-CDL task has the real expiry as its due date; the
    // missing-CDL task has no invented due date.
    const tasks = await request(app)
      .get('/v1/compliance/tasks?status=open')
      .set('Authorization', `Bearer ${org.access_token}`);
    const cdlExpired = tasks.body.data.find(
      (t: { kind: string; detail: { flag_state: string } }) =>
        t.kind === 'cdl_renewal' && t.detail.flag_state === 'expired',
    );
    expect(cdlExpired).toBeTruthy();
    expect(cdlExpired.due_date).toBe(isoDaysFromNow(-5));
    const cdlMissing = tasks.body.data.find(
      (t: { kind: string; detail: { flag_state: string } }) =>
        t.kind === 'cdl_renewal' && t.detail.flag_state === 'missing',
    );
    expect(cdlMissing).toBeTruthy();
    expect(cdlMissing.due_date).toBeNull();
  });

  it('re-running an evaluation never duplicates an open task', async () => {
    const org = await registerOrg('cmp-dedupe');
    await seedDriver(org.organization_id, { cdl_expiry: isoDaysFromNow(-2) });
    const first = await request(app)
      .post('/v1/compliance/evaluate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(first.status).toBe(201);
    expect(first.body.data.tasks_created).toBe(1);
    const second = await request(app)
      .post('/v1/compliance/evaluate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(second.body.data.tasks_created).toBe(0);
    expect(second.body.data.tasks_existing).toBe(1);
    const tasks = await request(app)
      .get('/v1/compliance/tasks?kind=cdl_renewal')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(tasks.body.data).toHaveLength(1);
  });

  it('a clean fleet evaluates with no flags and no tasks', async () => {
    const org = await registerOrg('cmp-clean');
    const driverId = await seedDriver(org.organization_id);
    const truckId = await seedTruck(org.organization_id);
    const trailerId = await seedTrailer(org.organization_id);
    // Record all required vehicle documents with distant expiries.
    for (const [subject, kind] of [
      ['truck', 'vehicle_registration'],
      ['truck', 'vehicle_insurance'],
      ['truck', 'annual_inspection'],
      ['trailer', 'annual_inspection'],
    ] as const) {
      const body: Record<string, unknown> = {
        kind,
        expiry_date: isoDaysFromNow(300),
      };
      if (subject === 'truck') body.truck_id = truckId;
      else body.trailer_id = trailerId;
      const created = await request(app)
        .post('/v1/compliance/documents')
        .set('Authorization', `Bearer ${org.access_token}`)
        .send(body);
      expect(created.status).toBe(201);
    }
    void driverId;
    const res = await request(app)
      .post('/v1/compliance/evaluate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(201);
    expect(res.body.data.flags).toEqual([]);
    expect(res.body.data.tasks_created).toBe(0);
  });

  it('document creation validates the subject and the tenant', async () => {
    const org = await registerOrg('cmp-docs');
    const driverId = await seedDriver(org.organization_id);
    // Two subjects at once is refused.
    const truckId = await seedTruck(org.organization_id);
    const both = await request(app)
      .post('/v1/compliance/documents')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        driver_id: driverId,
        truck_id: truckId,
        kind: 'cdl',
        expiry_date: isoDaysFromNow(90),
      });
    expect(both.status).toBe(400);
    // No subject at all is refused.
    const none = await request(app)
      .post('/v1/compliance/documents')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ kind: 'cdl', expiry_date: isoDaysFromNow(90) });
    expect(none.status).toBe(400);
    // Another tenant's driver is refused.
    const other = await registerOrg('cmp-docs-other');
    const cross = await request(app)
      .post('/v1/compliance/documents')
      .set('Authorization', `Bearer ${other.access_token}`)
      .send({ driver_id: driverId, kind: 'cdl', expiry_date: isoDaysFromNow(90) });
    expect(cross.status).toBe(404);
    // A valid document is listed back with its expiry.
    const created = await request(app)
      .post('/v1/compliance/documents')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ driver_id: driverId, kind: 'drug_test', expiry_date: isoDaysFromNow(180) });
    expect(created.status).toBe(201);
    const list = await request(app)
      .get(`/v1/compliance/documents?driver_id=${driverId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].kind).toBe('drug_test');
  });

  it('the qualification file is a checklist, never a verdict', async () => {
    const org = await registerOrg('cmp-dqf');
    const driverId = await seedDriver(org.organization_id, {
      cdl_expiry: isoDaysFromNow(10),
      medical_cert_expiry: isoDaysFromNow(-3),
    });
    const res = await request(app)
      .get(`/v1/compliance/drivers/${driverId}/qualification-file`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    const items = res.body.data.items as { item: string; state: string }[];
    expect(items.find((i) => i.item === 'CDL on file')?.state).toBe('expiring_soon');
    expect(items.find((i) => i.item === 'Medical certificate')?.state).toBe('expired');
    expect(JSON.stringify(res.body.data)).not.toContain('verdict');
    expect(res.body.data).not.toHaveProperty('verdict');
    // Another tenant gets 404.
    const other = await registerOrg('cmp-dqf-other');
    const cross = await request(app)
      .get(`/v1/compliance/drivers/${driverId}/qualification-file`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(cross.status).toBe(404);
  });

  it('task lifecycle: create, start, complete; done tasks cannot move again', async () => {
    const org = await registerOrg('cmp-tasks');
    const driverId = await seedDriver(org.organization_id);
    const created = await request(app)
      .post('/v1/compliance/tasks')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        driver_id: driverId,
        kind: 'dqf_review',
        title: 'Review driver qualification file',
        detail: { reason: 'annual review' },
        due_date: isoDaysFromNow(14),
      });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('open');
    const id = created.body.data.id as string;
    const started = await request(app)
      .post(`/v1/compliance/tasks/${id}/start`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(started.body.data.status).toBe('in_progress');
    const done = await request(app)
      .post(`/v1/compliance/tasks/${id}/complete`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(done.body.data.status).toBe('done');
    const again = await request(app)
      .post(`/v1/compliance/tasks/${id}/complete`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(again.status).toBe(409);
  });

  it('escalation opens a compliance_flag exception for a named owner', async () => {
    const org = await registerOrg('cmp-escalate');
    const safety = await loginAs(org, 'Safety');
    const driverId = await seedDriver(org.organization_id, { cdl_expiry: isoDaysFromNow(-30) });
    const evaluated = await request(app)
      .post('/v1/compliance/evaluate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(evaluated.status).toBe(201);
    const tasks = await request(app)
      .get('/v1/compliance/tasks?status=open')
      .set('Authorization', `Bearer ${org.access_token}`);
    const task = tasks.body.data[0];
    const res = await request(app)
      .post(`/v1/compliance/tasks/${task.id}/escalate`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        owner_id: safety.userId,
        note: 'CDL expired 30 days ago; driver must not be dispatched.',
      });
    expect(res.status).toBe(200);
    expect(res.body.data.exception_id).toBeTruthy();
    const exception = await queryOne<{
      type: string;
      severity: string;
      assigned_to: string;
      status: string;
    }>(`SELECT type, severity, assigned_to, status FROM exceptions WHERE id = $1`, [
      res.body.data.exception_id,
    ]);
    expect(exception).toEqual({
      type: 'compliance_flag',
      severity: 'high',
      assigned_to: safety.userId,
      status: 'open',
    });
    // The task itself is still open — escalation is not resolution.
    const after = await queryOne<{ status: string }>(
      `SELECT status FROM compliance_tasks WHERE id = $1`,
      [task.id],
    );
    expect(after!.status).toBe('open');
    void driverId;
  });

  it('the audit pack assembles drivers, vehicles, tasks, and exceptions', async () => {
    const org = await registerOrg('cmp-audit');
    await seedDriver(org.organization_id, { cdl_expiry: isoDaysFromNow(-1) });
    await seedTruck(org.organization_id);
    await request(app)
      .post('/v1/compliance/evaluate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const res = await request(app)
      .get('/v1/compliance/audit-pack')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    const pack = res.body.data;
    expect(pack.disclaimer).toContain('not a compliance certification');
    expect(pack.drivers).toHaveLength(1);
    expect(pack.drivers[0].items.some((i: { state: string }) => i.state === 'expired')).toBe(true);
    expect(pack.trucks).toHaveLength(1);
    expect(pack.open_tasks.length).toBeGreaterThan(0);
    expect(pack.open_compliance_exceptions).toEqual([]);
    expect(JSON.stringify(pack)).not.toContain('verdict');
  });

  it('evaluation history is recorded and listed latest first', async () => {
    const org = await registerOrg('cmp-history');
    await seedDriver(org.organization_id);
    await request(app)
      .post('/v1/compliance/evaluate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    await request(app)
      .post('/v1/compliance/evaluate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const res = await request(app)
      .get('/v1/compliance/evaluations')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0].drivers_checked).toBe(1);
  });

  it('a Safety user can manage, a Dispatcher can only view, Office cannot view at all', async () => {
    const org = await registerOrg('cmp-perms');
    const safety = await loginAs(org, 'Safety');
    const dispatcher = await loginAs(org, 'Dispatcher');
    const office = await loginAs(org, 'Office/AR Clerk');
    const driverId = await seedDriver(org.organization_id);
    const managed = await request(app)
      .post('/v1/compliance/documents')
      .set('Authorization', `Bearer ${safety.token}`)
      .send({ driver_id: driverId, kind: 'drug_test', expiry_date: isoDaysFromNow(90) });
    expect(managed.status).toBe(201);
    const forbidden = await request(app)
      .post('/v1/compliance/evaluate')
      .set('Authorization', `Bearer ${dispatcher.token}`)
      .send({});
    expect(forbidden.status).toBe(403);
    const viewed = await request(app)
      .get('/v1/compliance/tasks')
      .set('Authorization', `Bearer ${dispatcher.token}`);
    expect(viewed.status).toBe(200);
    const officeView = await request(app)
      .get('/v1/compliance/tasks')
      .set('Authorization', `Bearer ${office.token}`);
    expect(officeView.status).toBe(403);
  });

  it('another tenant sees no compliance data', async () => {
    const org = await registerOrg('cmp-tenant');
    await seedDriver(org.organization_id, { cdl_expiry: isoDaysFromNow(-1) });
    await request(app)
      .post('/v1/compliance/evaluate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const other = await registerOrg('cmp-tenant-other');
    const tasks = await request(app)
      .get('/v1/compliance/tasks')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(tasks.body.data).toHaveLength(0);
    const evaluations = await request(app)
      .get('/v1/compliance/evaluations')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(evaluations.body.data).toHaveLength(0);
  });
});

import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  app,
  closeTestResources,
  loginWithMfaOnce,
  registerOrg,
  seedDeliveredLoad,
} from './helpers';
import { query, queryOne } from '../src/db';

describe('Driver Communication Workflows (v0.7.4)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  async function seedDriver(
    orgId: string,
    overrides: { email?: string | null; phone?: string | null } = {},
  ): Promise<string> {
    const driver = await queryOne<{ id: string }>(
      `INSERT INTO drivers (organization_id, first_name, last_name, email, phone, status)
       VALUES ($1, 'Ada', 'Driver', $2, $3, 'active') RETURNING id`,
      [
        orgId,
        overrides.email === undefined ? 'ada.driver@example.test' : overrides.email,
        overrides.phone === undefined ? '+15551234567' : overrides.phone,
      ],
    );
    return driver!.id;
  }

  async function seedLoadWithDriver(orgId: string, driverId: string): Promise<string> {
    const { loadId } = await seedDeliveredLoad(orgId);
    await query(
      `UPDATE loads SET driver_id = $2, pickup_date = '2026-12-10T08:00:00Z',
       delivery_date = '2026-12-12T17:00:00Z' WHERE id = $1`,
      [loadId, driverId],
    );
    return loadId;
  }

  async function seedApprovedTemplate(
    org: { organization_id: string; access_token: string },
    kind = 'pickup_reminder',
    channel = 'sms',
  ): Promise<string> {
    const created = await request(app)
      .post('/v1/communications/templates')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        kind,
        channel,
        body: 'Hi {{driver_first_name}}, pickup for load {{load_number}} is {{pickup_date}}.',
      });
    expect(created.status).toBe(201);
    const templateId = created.body.data.id as string;
    const approved = await request(app)
      .post(`/v1/communications/templates/${templateId}/approve`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(approved.status).toBe(200);
    expect(approved.body.data.approved).toBe(true);
    return templateId;
  }

  it('preferences are stored and read back (channel, quiet hours, opt-out flag)', async () => {
    const org = await registerOrg('drv-prefs');
    const driverId = await seedDriver(org.organization_id);
    const res = await request(app)
      .put(`/v1/drivers/${driverId}/preferences`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        channel: 'email',
        quiet_hours_start: '22:00',
        quiet_hours_end: '06:00',
        language: 'en',
      });
    expect(res.status).toBe(200);
    expect(res.body.data.channel).toBe('email');
    expect(res.body.data.quiet_hours_start).toBe('22:00:00');
    expect(res.body.data.quiet_hours_end).toBe('06:00:00');
    const got = await request(app)
      .get(`/v1/drivers/${driverId}/preferences`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(got.status).toBe(200);
    expect(got.body.data.channel).toBe('email');
  });

  it('a template is created unapproved and cannot be used until approved', async () => {
    const org = await registerOrg('drv-tpl-unapproved');
    const driverId = await seedDriver(org.organization_id);
    const created = await request(app)
      .post('/v1/communications/templates')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ kind: 'pickup_reminder', channel: 'sms', body: 'Hi {{driver_first_name}}.' });
    expect(created.status).toBe(201);
    expect(created.body.data.approved).toBe(false);
    const res = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ driver_id: driverId, template_id: created.body.data.id, kind: 'pickup_reminder' });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/not approved/);
  });

  it('a template with an unknown placeholder is refused at creation', async () => {
    const org = await registerOrg('drv-tpl-bad');
    const res = await request(app)
      .post('/v1/communications/templates')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ kind: 'custom', channel: 'sms', body: 'Hi {{driver_ssn}}, call now.' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/unknown placeholder/);
  });

  it('an approved template renders with real load data (never invented dates)', async () => {
    const org = await registerOrg('drv-render');
    const driverId = await seedDriver(org.organization_id);
    const loadId = await seedLoadWithDriver(org.organization_id, driverId);
    const templateId = await seedApprovedTemplate(org, 'pickup_reminder', 'sms');
    const res = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        driver_id: driverId,
        load_id: loadId,
        template_id: templateId,
        kind: 'pickup_reminder',
      });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('draft');
    expect(res.body.data.body_text).toContain('Ada');
    expect(res.body.data.body_text).toContain('LD-');
    expect(res.body.data.body_text).toContain('2026-12-10');
    expect(res.body.data.body_text).not.toContain('{{');
  });

  it('a reminder uses the built-in default when no approved template exists', async () => {
    const org = await registerOrg('drv-reminder');
    const driverId = await seedDriver(org.organization_id);
    const loadId = await seedLoadWithDriver(org.organization_id, driverId);
    const res = await request(app)
      .post('/v1/communications/reminders')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'pickup_reminder', driver_id: driverId });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('draft');
    expect(res.body.data.template_id).toBeNull();
    expect(res.body.data.body_text).toMatch(/pickup for load LD-/);
  });

  it('a document reminder lists the real missing documents, honestly', async () => {
    const org = await registerOrg('drv-doc-reminder');
    const driverId = await seedDriver(org.organization_id);
    const loadId = await seedLoadWithDriver(org.organization_id, driverId);
    const res = await request(app)
      .post('/v1/communications/reminders')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'document_reminder', driver_id: driverId });
    expect(res.status).toBe(201);
    // No POD or BOL seeded for this load, so both are named.
    expect(res.body.data.body_text).toContain('signed POD');
    expect(res.body.data.body_text).toContain('bill of lading');
  });

  it('a message inside quiet hours is refused (immediate and scheduled)', async () => {
    const org = await registerOrg('drv-quiet');
    const driverId = await seedDriver(org.organization_id);
    await request(app)
      .put(`/v1/drivers/${driverId}/preferences`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'sms', quiet_hours_start: '00:00', quiet_hours_end: '23:59' });
    const now = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ driver_id: driverId, kind: 'status_update' });
    expect(now.status).toBe(409);
    expect(now.body.error.message).toMatch(/quiet hours/);

    await request(app)
      .put(`/v1/drivers/${driverId}/preferences`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'sms', quiet_hours_start: '22:00', quiet_hours_end: '06:00' });
    const scheduled = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        driver_id: driverId,
        kind: 'status_update',
        scheduled_for: '2026-12-06T02:00:00Z',
      });
    expect(scheduled.status).toBe(409);
    expect(scheduled.body.error.message).toMatch(/quiet hours/);
  });

  it('an opted-out driver cannot be messaged and the dispatcher is flagged', async () => {
    const org = await registerOrg('drv-optout');
    const driverId = await seedDriver(org.organization_id);
    const loadId = await seedLoadWithDriver(org.organization_id, driverId);
    await request(app)
      .put(`/v1/drivers/${driverId}/preferences`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ opted_out: true });
    const res = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ driver_id: driverId, load_id: loadId, kind: 'status_update' });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/opted out/);
    const exception = await queryOne<{ id: string }>(
      `SELECT id FROM exceptions WHERE organization_id = $1 AND type = 'communication_failed'`,
      [org.organization_id],
    );
    expect(exception).not.toBeNull();
  });

  it('a driver with no phone cannot be messaged by SMS and the dispatcher is flagged', async () => {
    const org = await registerOrg('drv-nophone');
    const driverId = await seedDriver(org.organization_id, { phone: null });
    const res = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ driver_id: driverId, kind: 'status_update', channel: 'sms' });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/no phone number/);
    const exception = await queryOne<{ id: string }>(
      `SELECT id FROM exceptions WHERE organization_id = $1 AND type = 'communication_failed'`,
      [org.organization_id],
    );
    expect(exception).not.toBeNull();
  });

  it('approval logs the message (never sends) and rejection rejects it', async () => {
    const org = await registerOrg('drv-approve');
    const driverId = await seedDriver(org.organization_id);
    const loadId = await seedLoadWithDriver(org.organization_id, driverId);
    const templateId = await seedApprovedTemplate(org, 'status_update', 'email');
    const created = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        driver_id: driverId,
        load_id: loadId,
        template_id: templateId,
        kind: 'status_update',
      });
    expect(created.status).toBe(201);
    const messageId = created.body.data.id as string;
    expect(created.body.data.recipient).toBe('ada.driver@example.test');
    const requested = await request(app)
      .post(`/v1/communications/driver-messages/${messageId}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(requested.status).toBe(200);
    const approvalId = requested.body.data.approval_id as string;
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const decided = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'approved' });
    expect(decided.status).toBe(200);
    expect(decided.body.data.driver_message_execution.transport).toBe('log');
    expect(decided.body.data.driver_message_execution.status).toBe('logged');
    const row = await queryOne<{ status: string }>(
      `SELECT status FROM driver_messages WHERE id = $1`,
      [messageId],
    );
    expect(row!.status).toBe('logged');

    // A second message, rejected in the center.
    const created2 = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        driver_id: driverId,
        load_id: loadId,
        template_id: templateId,
        kind: 'status_update',
      });
    const requested2 = await request(app)
      .post(`/v1/communications/driver-messages/${created2.body.data.id}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const rejected = await request(app)
      .post(`/v1/approvals/${requested2.body.data.approval_id}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'rejected', note: 'Wrong driver.' });
    expect(rejected.status).toBe(200);
    const row2 = await queryOne<{ status: string }>(
      `SELECT status FROM driver_messages WHERE id = $1`,
      [created2.body.data.id],
    );
    expect(row2!.status).toBe('rejected');
    const exception = await queryOne<{ id: string }>(
      `SELECT id FROM exceptions WHERE organization_id = $1 AND load_id = $2 AND type = 'approval_rejected'`,
      [org.organization_id, loadId],
    );
    expect(exception).not.toBeNull();
  });

  it('an edited decision on a driver message approval is refused', async () => {
    const org = await registerOrg('drv-edited');
    const driverId = await seedDriver(org.organization_id);
    const templateId = await seedApprovedTemplate(org, 'status_update', 'email');
    const created = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ driver_id: driverId, template_id: templateId, kind: 'status_update' });
    const requested = await request(app)
      .post(`/v1/communications/driver-messages/${created.body.data.id}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const res = await request(app)
      .post(`/v1/approvals/${requested.body.data.approval_id}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'edited', edits: { body_text: 'Changed' } });
    expect(res.status).toBe(400);
  });

  it('a draft can be cancelled, and history lists messages both ways', async () => {
    const org = await registerOrg('drv-history');
    const driverId = await seedDriver(org.organization_id);
    const loadId = await seedLoadWithDriver(org.organization_id, driverId);
    const created = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ driver_id: driverId, load_id: loadId, kind: 'status_update' });
    const messageId = created.body.data.id as string;
    const cancelled = await request(app)
      .post(`/v1/communications/driver-messages/${messageId}/cancel`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');
    const byDriver = await request(app)
      .get(`/v1/communications/driver-messages?driver_id=${driverId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(byDriver.status).toBe(200);
    expect(byDriver.body.data).toHaveLength(1);
    const byLoad = await request(app)
      .get(`/v1/communications/driver-messages?load_id=${loadId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(byLoad.body.data).toHaveLength(1);
  });

  it('cross-tenant access returns 404', async () => {
    const orgA = await registerOrg('drv-tenant-a');
    const orgB = await registerOrg('drv-tenant-b');
    const driverId = await seedDriver(orgA.organization_id);
    const created = await request(app)
      .post('/v1/communications/driver-messages')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({ driver_id: driverId, kind: 'status_update' });
    const res = await request(app)
      .get(`/v1/communications/driver-messages/${created.body.data.id}`)
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(res.status).toBe(404);
  });
});

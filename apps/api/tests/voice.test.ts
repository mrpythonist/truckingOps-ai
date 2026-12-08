import { afterAll, describe, expect, it } from 'vitest';
import { authenticator } from 'otplib';
import request from 'supertest';
import { app, closeTestResources, registerOrg, seedDeliveredLoad, type TestOrg } from './helpers';
import { query } from '../src/db';

/** Promote an org owner to Platform Admin (MFA first, then login with a code). */
async function makePlatformAdmin(org: TestOrg): Promise<string> {
  const setup = await request(app)
    .post('/v1/auth/mfa/setup')
    .set('Authorization', `Bearer ${org.access_token}`);
  expect(setup.status).toBe(200);
  const secret = setup.body.secret as string;
  const enable = await request(app)
    .post('/v1/auth/mfa/enable')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ code: authenticator.generate(secret) });
  expect(enable.status).toBe(200);
  await query(
    `UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'Platform Admin' AND organization_id IS NULL) WHERE id = $1`,
    [org.user_id],
  );
  const login = await request(app)
    .post('/v1/auth/login')
    .send({ email: org.email, password: org.password, totp_code: authenticator.generate(secret) });
  if (login.status === 200) return login.body.tokens.access_token as string;
  const retry = await request(app)
    .post('/v1/auth/login')
    .send({ email: org.email, password: org.password, totp_code: authenticator.generate(secret) });
  expect(retry.status).toBe(200);
  return retry.body.tokens.access_token as string;
}

function uniqueKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

describe('voice and communication operations (Phase 11, v1.4.0)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('the two standard workflows are seeded approved', async () => {
    const org = await registerOrg('voice-seed');
    const res = await request(app)
      .get('/v1/voice/workflows')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    const keys = (res.body.data as Array<{ key: string; status: string }>).map((w) => w.key);
    expect(keys).toContain('driver_check_in');
    expect(keys).toContain('broker_status_update');
    for (const w of res.body.data as Array<{ status: string }>) {
      expect(w.status).toBe('approved');
    }
  });

  it('an admin creates and approves a workflow; a tenant cannot (403)', async () => {
    const org = await registerOrg('voice-admin');
    const admin = await makePlatformAdmin(org);
    const key = uniqueKey('custom-workflow');
    const created = await request(app)
      .post('/v1/admin/voice/workflows')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        key,
        name: 'Custom Call',
        purpose: 'general',
        script: { greeting: 'Hello.' },
        guardrails: 'Be polite.',
      });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('draft');

    // org was promoted to Platform Admin above, so a tenant check needs
    // a different organization that was never promoted.
    const tenant = await registerOrg('voice-tenant');
    const denied = await request(app)
      .post('/v1/admin/voice/workflows')
      .set('Authorization', `Bearer ${tenant.access_token}`)
      .send({ key: uniqueKey('x'), name: 'X', purpose: 'general' });
    expect(denied.status).toBe(403);

    const dup = await request(app)
      .post('/v1/admin/voice/workflows')
      .set('Authorization', `Bearer ${admin}`)
      .send({ key, name: 'Again', purpose: 'general' });
    expect(dup.status).toBe(409);

    const approved = await request(app)
      .post(`/v1/admin/voice/workflows/${created.body.data.id}/approve`)
      .set('Authorization', `Bearer ${admin}`);
    expect(approved.status).toBe(200);
    expect(approved.body.data.status).toBe('approved');
    expect(approved.body.data.approved_at).not.toBeNull();

    const again = await request(app)
      .post(`/v1/admin/voice/workflows/${created.body.data.id}/approve`)
      .set('Authorization', `Bearer ${admin}`);
    expect(again.status).toBe(409);

    const retired = await request(app)
      .post(`/v1/admin/voice/workflows/${created.body.data.id}/retire`)
      .set('Authorization', `Bearer ${admin}`);
    expect(retired.status).toBe(200);
    expect(retired.body.data.status).toBe('retired');
  });

  it('a call with a summary requires recorded consent', async () => {
    const org = await registerOrg('voice-consent');
    const token = org.access_token;

    const noConsent = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({
        direction: 'outbound',
        party_type: 'driver',
        party_name: 'Ada Driver',
        phone: '+1-555-0100',
        summary: 'Driver said everything is fine.',
        outcome: 'resolved',
      });
    expect(noConsent.status).toBe(400);

    const mismatch = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({
        direction: 'outbound',
        party_type: 'driver',
        party_name: 'Ada Driver',
        phone: '+1-555-0100',
        consent_recorded: true,
        consent_method: 'none',
        outcome: 'resolved',
      });
    expect(mismatch.status).toBe(400);

    const ok = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({
        direction: 'outbound',
        party_type: 'driver',
        party_name: 'Ada Driver',
        phone: '+1-555-0100',
        consent_recorded: true,
        consent_method: 'verbal',
        summary: 'Driver is on schedule.',
        outcome: 'resolved',
        duration_seconds: 180,
      });
    expect(ok.status).toBe(201);
    expect(ok.body.data.summary).toBe('Driver is on schedule.');
    expect(ok.body.data.consent_recorded).toBe(true);

    // A call without consent can be recorded — outcome and duration
    // only, never a summary.
    const noSummary = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({
        direction: 'inbound',
        party_type: 'broker',
        party_name: 'ACME Brokers',
        phone: '+1-555-0200',
        outcome: 'no_answer',
        duration_seconds: 0,
      });
    expect(noSummary.status).toBe(201);
    expect(noSummary.body.data.summary).toBeNull();

    const badPhone = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({
        direction: 'outbound',
        party_type: 'driver',
        party_name: 'Ada Driver',
        phone: 'not-a-phone',
        outcome: 'resolved',
      });
    expect(badPhone.status).toBe(400);
  });

  it('a call needs an approved workflow; a draft workflow is rejected', async () => {
    const org = await registerOrg('voice-wf');
    const admin = await makePlatformAdmin(org);
    const tenant = await registerOrg('voice-wf-tenant');
    const created = await request(app)
      .post('/v1/admin/voice/workflows')
      .set('Authorization', `Bearer ${admin}`)
      .send({ key: uniqueKey('draft-wf'), name: 'Draft', purpose: 'driver_call' });
    const draftId = created.body.data.id as string;

    const blocked = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${tenant.access_token}`)
      .send({
        workflow_id: draftId,
        direction: 'outbound',
        party_type: 'driver',
        party_name: 'Ada Driver',
        phone: '+1-555-0100',
        outcome: 'resolved',
      });
    expect(blocked.status).toBe(409);

    await request(app)
      .post(`/v1/admin/voice/workflows/${draftId}/approve`)
      .set('Authorization', `Bearer ${admin}`);
    const allowed = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${tenant.access_token}`)
      .send({
        workflow_id: draftId,
        direction: 'outbound',
        party_type: 'driver',
        party_name: 'Ada Driver',
        phone: '+1-555-0100',
        outcome: 'follow_up',
      });
    expect(allowed.status).toBe(201);
    expect(allowed.body.data.workflow_id).toBe(draftId);

    const unknown = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${tenant.access_token}`)
      .send({
        workflow_id: '00000000-0000-0000-0000-000000000000',
        direction: 'outbound',
        party_type: 'driver',
        party_name: 'Ada Driver',
        phone: '+1-555-0100',
        outcome: 'resolved',
      });
    expect(unknown.status).toBe(404);
  });

  it('a call can be linked to a load, listed, filtered, and updated', async () => {
    const org = await registerOrg('voice-list');
    const token = org.access_token;
    const { loadId } = await seedDeliveredLoad(org.organization_id);

    const call = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({
        direction: 'outbound',
        party_type: 'broker',
        party_name: 'ACME Brokers',
        phone: '+1-555-0200',
        consent_recorded: true,
        consent_method: 'written',
        summary: 'Broker confirmed the delivery window.',
        outcome: 'follow_up',
        load_id: loadId,
      });
    expect(call.status).toBe(201);
    const callId = call.body.data.id as string;

    const badLoad = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({
        direction: 'outbound',
        party_type: 'broker',
        party_name: 'ACME',
        phone: '+1-555-0200',
        outcome: 'resolved',
        load_id: '00000000-0000-0000-0000-000000000000',
      });
    expect(badLoad.status).toBe(404);

    const listed = await request(app)
      .get('/v1/voice/calls?outcome=follow_up')
      .set('Authorization', `Bearer ${token}`);
    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].load_id).toBe(loadId);

    const none = await request(app)
      .get('/v1/voice/calls?outcome=resolved')
      .set('Authorization', `Bearer ${token}`);
    expect(none.body.data).toEqual([]);

    const updated = await request(app)
      .patch(`/v1/voice/calls/${callId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ outcome: 'resolved' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.outcome).toBe('resolved');
    expect(updated.body.data.summary).toBe('Broker confirmed the delivery window.');

    // Updating the summary on a call recorded without consent is refused.
    const noConsentCall = await request(app)
      .post('/v1/voice/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({
        direction: 'inbound',
        party_type: 'driver',
        party_name: 'Bo Driver',
        phone: '+1-555-0300',
        outcome: 'voicemail',
      });
    const refused = await request(app)
      .patch(`/v1/voice/calls/${noConsentCall.body.data.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ summary: 'Trying to add a summary without consent.' });
    expect(refused.status).toBe(400);
  });

  it('the outcome summary counts real calls and reports honest zeros', async () => {
    const org = await registerOrg('voice-outcomes');
    const token = org.access_token;

    const empty = await request(app)
      .get('/v1/voice/outcomes')
      .set('Authorization', `Bearer ${token}`);
    expect(empty.status).toBe(200);
    expect(empty.body.data.total_calls).toBe(0);
    expect(empty.body.data.by_outcome).toEqual([]);

    for (const outcome of ['resolved', 'resolved', 'escalated', 'no_answer']) {
      const res = await request(app)
        .post('/v1/voice/calls')
        .set('Authorization', `Bearer ${token}`)
        .send({
          direction: 'outbound',
          party_type: outcome === 'escalated' ? 'broker' : 'driver',
          party_name: 'Someone',
          phone: '+1-555-0100',
          outcome,
        });
      expect(res.status).toBe(201);
    }
    const summary = await request(app)
      .get('/v1/voice/outcomes')
      .set('Authorization', `Bearer ${token}`);
    expect(summary.body.data.total_calls).toBe(4);
    expect(summary.body.data.escalated_count).toBe(1);
    const byOutcome = new Map(
      (summary.body.data.by_outcome as Array<{ outcome: string; count: number }>).map((r) => [
        r.outcome,
        r.count,
      ]),
    );
    expect(byOutcome.get('resolved')).toBe(2);
    expect(byOutcome.get('escalated')).toBe(1);
    expect(byOutcome.get('no_answer')).toBe(1);
  });
});

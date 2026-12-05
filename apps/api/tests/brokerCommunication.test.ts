import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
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
 * Broker Communication Agent (v0.7.3): inbound classification, load
 * context, drafts from real data only, approval before any send,
 * unusual-request escalation. Email is logged, never sent.
 */

describe('broker communication agent', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  async function seedMessage(orgId: string, subject: string, body: string): Promise<string> {
    const hash = createHash('sha256')
      .update(['dispatch@acme-broker.example', subject, body].join('\n'))
      .digest('hex');
    const message = await queryOne<{ id: string }>(
      `INSERT INTO email_messages
         (organization_id, provider, provider_message_id, from_address, subject, body_text,
          received_at, classification, classification_confidence, content_hash, status)
       VALUES ($1, 'gmail', $2, 'dispatch@acme-broker.example', $3, $4, now(),
         'unclassified', NULL, $5, 'new') RETURNING id`,
      [orgId, `msg-${randomUUID()}`, subject, body, hash],
    );
    return message!.id;
  }

  async function seedLoadWithBroker(orgId: string): Promise<string> {
    const { loadId, brokerId } = await seedDeliveredLoad(orgId);
    await query(
      `UPDATE brokers SET email = 'dispatch@acme-broker.example', billing_email = 'billing@acme-broker.example' WHERE id = $1`,
      [brokerId],
    );
    await query(
      `UPDATE loads SET status = 'in_transit', pickup_date = '2026-12-10T08:00:00Z',
         delivery_date = '2026-12-11T17:00:00Z' WHERE id = $1`,
      [loadId],
    );
    return loadId;
  }

  it('classifies an inbound status request and links it by load number', async () => {
    const org = await registerOrg('brk-classify');
    const loadId = await seedLoadWithBroker(org.organization_id);
    const load = await queryOne<{ load_number: string }>(
      `SELECT load_number FROM loads WHERE id = $1`,
      [loadId],
    );
    const messageId = await seedMessage(
      org.organization_id,
      `Status on ${load!.load_number}?`,
      `Hi, can you update us on the pickup and delivery for load ${load!.load_number}?`,
    );
    const res = await request(app)
      .post('/v1/communications/broker/classify-inbound')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email_message_id: messageId });
    expect(res.status).toBe(201);
    expect(res.body.data.classification).toBe('load_related');
    expect(res.body.data.load_id).toBe(loadId);
    expect(res.body.data.status).toBe('draft');
    // Re-classifying the same email returns the same row, never a duplicate.
    const again = await request(app)
      .post('/v1/communications/broker/classify-inbound')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email_message_id: messageId });
    expect(again.status).toBe(201);
    expect(again.body.data.id).toBe(res.body.data.id);
  });

  it('an email matching no load is recorded unlinked, never dropped', async () => {
    const org = await registerOrg('brk-noload');
    const messageId = await seedMessage(
      org.organization_id,
      'Hello',
      'Just checking in on our account.',
    );
    const res = await request(app)
      .post('/v1/communications/broker/classify-inbound')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email_message_id: messageId });
    expect(res.status).toBe(201);
    expect(res.body.data.load_id).toBeNull();
    expect(res.body.data.classification).toBe('other');
  });

  it('a rate-change request is escalated, never answered', async () => {
    const org = await registerOrg('brk-escalate');
    const loadId = await seedLoadWithBroker(org.organization_id);
    const load = await queryOne<{ load_number: string }>(
      `SELECT load_number FROM loads WHERE id = $1`,
      [loadId],
    );
    const messageId = await seedMessage(
      org.organization_id,
      `Rate change for ${load!.load_number}`,
      'We need to change the rate to $1,800. Please confirm you accept.',
    );
    const res = await request(app)
      .post('/v1/communications/broker/classify-inbound')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email_message_id: messageId });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('escalated');
    expect(res.body.data.kind).toBe('escalation');
    const exception = await queryOne<{ id: string }>(
      `SELECT id FROM exceptions WHERE organization_id = $1 AND load_id = $2 AND type = 'unusual_broker_request'`,
      [org.organization_id, loadId],
    );
    expect(exception).not.toBeNull();
    // No draft was prepared for the escalated request.
    const drafts = await request(app)
      .get(`/v1/communications/broker?load_id=${loadId}&direction=outbound`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(drafts.body.data).toEqual([]);
  });

  it('a status draft uses real load data and never invents a date', async () => {
    const org = await registerOrg('brk-draft');
    const loadId = await seedLoadWithBroker(org.organization_id);
    await query(`UPDATE loads SET pickup_date = NULL, delivery_date = NULL WHERE id = $1`, [
      loadId,
    ]);
    const res = await request(app)
      .post('/v1/communications/broker/drafts')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'status_update' });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('draft');
    expect(res.body.data.recipient).toBe('billing@acme-broker.example');
    expect(res.body.data.body_text).toMatch(/Pickup: not scheduled\./);
    expect(res.body.data.body_text).toMatch(/Delivery: not scheduled\./);
    expect(res.body.data.body_text).not.toMatch(/2026/);
  });

  it('a delivery draft reports the missing POD honestly', async () => {
    const org = await registerOrg('brk-pod');
    const loadId = await seedLoadWithBroker(org.organization_id);
    const res = await request(app)
      .post('/v1/communications/broker/drafts')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'delivery_confirmation' });
    expect(res.body.data.body_text).toMatch(/not yet on file/);
  });

  it('a missing-information draft lists what is actually missing', async () => {
    const org = await registerOrg('brk-missing');
    const loadId = await seedLoadWithBroker(org.organization_id);
    const res = await request(app)
      .post('/v1/communications/broker/drafts')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'missing_information' });
    expect(res.body.data.body_text).toMatch(/assigned driver/);
    expect(res.body.data.body_text).toMatch(/bill of lading/);
  });

  it('a draft with no broker email is refused', async () => {
    const org = await registerOrg('brk-noemail');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const res = await request(app)
      .post('/v1/communications/broker/drafts')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'status_update' });
    expect(res.status).toBe(409);
  });

  it('approval logs the message (never sends) and rejection rejects the draft', async () => {
    const org = await registerOrg('brk-approve');
    const loadId = await seedLoadWithBroker(org.organization_id);
    const draft = await request(app)
      .post('/v1/communications/broker/drafts')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'pickup_confirmation' });
    const draftId = draft.body.data.id as string;
    const requested = await request(app)
      .post(`/v1/communications/broker/${draftId}/request-approval`)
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
    expect(decided.body.data.communication_execution.transport).toBe('log');
    expect(decided.body.data.communication_execution.status).toBe('logged');
    const row = await queryOne<{ status: string }>(
      `SELECT status FROM broker_communications WHERE id = $1`,
      [draftId],
    );
    expect(row!.status).toBe('logged');

    // A second draft, rejected in the center.
    const draft2 = await request(app)
      .post('/v1/communications/broker/drafts')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'status_update' });
    const requested2 = await request(app)
      .post(`/v1/communications/broker/${draft2.body.data.id}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const rejected = await request(app)
      .post(`/v1/approvals/${requested2.body.data.approval_id}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'rejected', note: 'Wrong dates.' });
    expect(rejected.status).toBe(200);
    const row2 = await queryOne<{ status: string }>(
      `SELECT status FROM broker_communications WHERE id = $1`,
      [draft2.body.data.id],
    );
    expect(row2!.status).toBe('rejected');
    const exception = await queryOne<{ id: string }>(
      `SELECT id FROM exceptions WHERE organization_id = $1 AND load_id = $2 AND type = 'approval_rejected'`,
      [org.organization_id, loadId],
    );
    expect(exception).not.toBeNull();
  });

  it('an edited decision on a communication approval is refused', async () => {
    const org = await registerOrg('brk-edited');
    const loadId = await seedLoadWithBroker(org.organization_id);
    const draft = await request(app)
      .post('/v1/communications/broker/drafts')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'status_update' });
    const requested = await request(app)
      .post(`/v1/communications/broker/${draft.body.data.id}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const res = await request(app)
      .post(`/v1/approvals/${requested.body.data.approval_id}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'edited', edits: { subject: 'Changed' } });
    expect(res.status).toBe(400);
  });

  it('cancelling a draft works; communication history lists both directions', async () => {
    const org = await registerOrg('brk-history');
    const loadId = await seedLoadWithBroker(org.organization_id);
    const load = await queryOne<{ load_number: string }>(
      `SELECT load_number FROM loads WHERE id = $1`,
      [loadId],
    );
    const messageId = await seedMessage(
      org.organization_id,
      'Status?',
      `Can you update us on the pickup and delivery for load ${load!.load_number}?`,
    );
    await request(app)
      .post('/v1/communications/broker/classify-inbound')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email_message_id: messageId });
    const draft = await request(app)
      .post('/v1/communications/broker/drafts')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'status_update' });
    const cancelled = await request(app)
      .post(`/v1/communications/broker/${draft.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(cancelled.body.data.status).toBe('cancelled');
    const history = await request(app)
      .get(`/v1/communications/broker?load_id=${loadId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(history.body.data).toHaveLength(2);
    const directions = history.body.data.map((c: { direction: string }) => c.direction).sort();
    expect(directions).toEqual(['inbound', 'outbound']);
  });

  it('another organization cannot read communications', async () => {
    const org = await registerOrg('brk-iso-a');
    const loadId = await seedLoadWithBroker(org.organization_id);
    const draft = await request(app)
      .post('/v1/communications/broker/drafts')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId, kind: 'status_update' });
    const other = await registerOrg('brk-iso-b');
    const res = await request(app)
      .get(`/v1/communications/broker/${draft.body.data.id}`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(res.status).toBe(404);
  });
});

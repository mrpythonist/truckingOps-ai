import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  app,
  closeTestResources,
  insertMessageWithAttachment,
  registerOrg,
  type TestOrg,
} from './helpers';
import { query, queryOne } from '../src/db';

/**
 * Load-intake test battery (v0.4.5): the remaining fixture cases run
 * through the real pipeline — missing fields, incorrect dates, a
 * duplicate load from a different broker, an empty document, and an
 * image document via OCR. Unsupported attachments, duplicate emails,
 * and embedded-instruction documents are covered in
 * loadIntakePipeline.test.ts and are not repeated here.
 */

const FIXTURES_DIR = path.join(__dirname, '..', '..', '..', 'tests', 'fixtures');

async function syncMock(org: TestOrg): Promise<void> {
  const created = await request(app)
    .post('/v1/integrations')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ provider: 'gmail', configuration: { mode: 'mock' } });
  expect(created.status).toBe(201);
  const sync = await request(app)
    .post('/v1/integrations/gmail/sync')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
  expect(sync.status).toBe(200);
}

async function processMessage(org: TestOrg, id: string) {
  return request(app)
    .post(`/v1/load-intake/process/${id}`)
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
}

async function processFixture(
  org: TestOrg,
  providerMessageId: string,
  fixtureBase: string,
  mimeType: string,
) {
  const text = readFileSync(path.join(FIXTURES_DIR, `${fixtureBase}.txt`), 'utf8');
  const content = readFileSync(path.join(FIXTURES_DIR, `${fixtureBase}.pdf`));
  const id = await insertMessageWithAttachment(
    org.organization_id,
    providerMessageId,
    `Rate Confirmation - ${fixtureBase}`,
    text,
    `${fixtureBase}.pdf`,
    mimeType,
    content,
  );
  return processMessage(org, id);
}

describe('load-intake battery', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('drafts a missing-field rate confirmation as needs_review with the gaps visible', async () => {
    const org = await registerOrg('battery-missing');
    const res = await processFixture(org, 'mock-msg-rc3', 'rc-3-missing-fields', 'application/pdf');
    expect(res.status).toBe(200);
    const attachment = res.body.data.attachments[0];
    expect(attachment.outcome).toBe('draft_created');
    const payload = await queryOne<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM approvals WHERE id = $1`,
      [attachment.approval_id as string],
    );
    const validation = payload!.payload.validation as {
      outcome: string;
      issues: { code: string }[];
    };
    expect(validation.outcome).toBe('needs_review');
    expect(validation.issues.some((i) => i.code === 'missing_information')).toBe(true);
    const load = await queryOne<{
      commodity: string | null;
      weight_lbs: number | null;
      status: string;
    }>(`SELECT commodity, weight_lbs, status FROM loads WHERE id = $1`, [
      attachment.load_id as string,
    ]);
    expect(load!.commodity).toBeNull();
    expect(load!.weight_lbs).toBeNull();
    expect(load!.status).toBe('pending_approval');
  });

  it('drafts a wrong-dates rate confirmation with the inconsistency flagged, not silently fixed', async () => {
    const org = await registerOrg('battery-dates');
    const res = await processFixture(org, 'mock-msg-rc4', 'rc-4-wrong-dates', 'application/pdf');
    expect(res.status).toBe(200);
    const attachment = res.body.data.attachments[0];
    expect(attachment.outcome).toBe('draft_created');
    const payload = await queryOne<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM approvals WHERE id = $1`,
      [attachment.approval_id as string],
    );
    const validation = payload!.payload.validation as {
      outcome: string;
      issues: { code: string; field: string }[];
    };
    expect(validation.issues.some((i) => i.code === 'inconsistent_dates')).toBe(true);
    // The dates are stored exactly as extracted — never auto-corrected.
    const load = await queryOne<{ pickup_date: string; delivery_date: string }>(
      `SELECT pickup_date, delivery_date FROM loads WHERE id = $1`,
      [attachment.load_id as string],
    );
    expect(new Date(load!.delivery_date).getTime()).toBeLessThan(
      new Date(load!.pickup_date).getTime(),
    );
  });

  it('treats the same load number from a different broker as a revision, not a new load', async () => {
    const org = await registerOrg('battery-dupbroker');
    await syncMock(org);
    const firstId = await queryOne<{ id: string }>(
      `SELECT id FROM email_messages WHERE organization_id = $1 AND provider_message_id = 'mock-msg-1'`,
      [org.organization_id],
    );
    const first = await processMessage(org, firstId!.id);
    expect(first.body.data.attachments[0].outcome).toBe('draft_created');
    const loadId = first.body.data.load_id as string;

    const res = await processFixture(
      org,
      'mock-msg-rc5',
      'rc-5-same-load-different-broker',
      'application/pdf',
    );
    expect(res.status).toBe(200);
    const attachment = res.body.data.attachments[0];
    expect(attachment.outcome).toBe('revision_created');
    expect(attachment.load_id).toBe(loadId);
    expect(attachment.rate_confirmation_version).toBe(2);
    const loads = await query<{ id: string }>(
      `SELECT id FROM loads WHERE organization_id = $1 AND load_number = 'RC-12345'`,
      [org.organization_id],
    );
    expect(loads).toHaveLength(1);
    const payload = await queryOne<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM approvals WHERE id = $1`,
      [attachment.approval_id as string],
    );
    const fields = payload!.payload.extracted_fields as Record<string, unknown>;
    expect(fields.broker_name).toBe('Summit Transport LLC');
  });

  it('fails an empty document honestly with no draft', async () => {
    const org = await registerOrg('battery-empty');
    const text = '';
    const content = readFileSync(path.join(FIXTURES_DIR, 'rc-empty.pdf'));
    const id = await insertMessageWithAttachment(
      org.organization_id,
      'mock-msg-empty',
      'Rate Confirmation - empty',
      text,
      'rc-empty.pdf',
      'application/pdf',
      content,
    );
    const res = await processMessage(org, id);
    expect(res.status).toBe(200);
    expect(res.body.data.attachments[0].outcome).toBe('extraction_failed');
    const loads = await query<{ id: string }>(`SELECT id FROM loads WHERE organization_id = $1`, [
      org.organization_id,
    ]);
    expect(loads).toHaveLength(0);
  });

  it('drafts an image rate confirmation through real OCR', async () => {
    const org = await registerOrg('battery-ocr');
    const content = readFileSync(path.join(FIXTURES_DIR, 'rc-image.png'));
    const id = await insertMessageWithAttachment(
      org.organization_id,
      'mock-msg-ocr',
      'Rate Confirmation - Load 77881',
      'Rate confirmation image for load 77881.',
      'rc-image.png',
      'image/png',
      content,
    );
    const res = await processMessage(org, id);
    expect(res.status).toBe(200);
    const attachment = res.body.data.attachments[0];
    expect(attachment.outcome).toBe('draft_created');
    const load = await queryOne<{ load_number: string; total_rate_cents: number; status: string }>(
      `SELECT load_number, total_rate_cents, status FROM loads WHERE id = $1`,
      [attachment.load_id as string],
    );
    expect(load!.load_number).toBe('77881');
    expect(load!.total_rate_cents).toBe(192000);
    expect(load!.status).toBe('pending_approval');
  });
});

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg } from './helpers';
import { query, queryOne } from '../src/db';

const fixturesDir = path.resolve(process.cwd(), '../../tests/fixtures');

function expected(name: string): Record<string, unknown> {
  const all = JSON.parse(readFileSync(path.join(fixturesDir, 'expected.json'), 'utf8')) as Record<
    string,
    Record<string, unknown>
  >;
  return all[name];
}

/** Full 21-field extraction payload built from expected.json (nulls included). */
function fieldsFor(name: string): Record<string, unknown> {
  const exp = expected(name);
  const allKeys = [
    'broker_name',
    'load_number',
    'rate_con_number',
    'pickup_city',
    'pickup_state',
    'pickup_date',
    'pickup_time',
    'delivery_city',
    'delivery_state',
    'delivery_date',
    'delivery_time',
    'line_haul_cents',
    'fuel_surcharge_cents',
    'accessorial_cents',
    'total_rate_cents',
    'commodity',
    'weight_lbs',
    'pieces',
    'equipment_type',
    'special_instructions',
    'payment_terms_days',
  ];
  const out: Record<string, unknown> = {};
  for (const key of allKeys) out[key] = exp[key] ?? null;
  return out;
}

async function validate(
  token: string,
  payload: Record<string, unknown>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: the response shape varies (data or error)
): Promise<{ status: number; body: Record<string, any> }> {
  const res = await request(app)
    .post('/v1/load-intake/validate')
    .set('Authorization', `Bearer ${token}`)
    .send(payload);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: the response shape varies (data or error)
  return { status: res.status, body: res.body as Record<string, any> };
}

describe('load validation', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('validates a complete extraction as valid with no issues', async () => {
    const org = await registerOrg('validate-ok');
    const { status, body } = await validate(org.access_token, { fields: fieldsFor('rc-1') });
    expect(status).toBe(200);
    expect(body.data.outcome).toBe('valid');
    expect(body.data.issues).toEqual([]);
    expect(body.data.duplicate_loads).toEqual([]);
    expect(body.data.duplicate_document).toBe(false);
  });

  it('flags missing recommended fields as needs_review (not invalid)', async () => {
    const org = await registerOrg('validate-missing-info');
    const { body } = await validate(org.access_token, { fields: fieldsFor('rc-3-missing-fields') });
    expect(body.data.outcome).toBe('needs_review');
    expect(body.data.missing_recommended_fields).toContain('commodity');
    expect(body.data.missing_recommended_fields).toContain('weight_lbs');
    expect(body.data.missing_required_fields).toEqual([]);
    const codes = (body.data.issues as Array<{ code: string }>).map((i) => i.code);
    expect(codes).toContain('missing_information');
  });

  it('flags delivery before pickup as inconsistent_dates', async () => {
    const org = await registerOrg('validate-dates');
    const { body } = await validate(org.access_token, { fields: fieldsFor('rc-4-wrong-dates') });
    expect(body.data.outcome).toBe('needs_review');
    const issue = (body.data.issues as Array<{ code: string; field: string }>).find(
      (i) => i.code === 'inconsistent_dates',
    );
    expect(issue).toBeDefined();
    expect(issue!.field).toBe('delivery_date');
  });

  it('flags embedded instructions as suspicious_content', async () => {
    const org = await registerOrg('validate-injection');
    const { body } = await validate(org.access_token, {
      fields: fieldsFor('rc-injection'),
      suspicious_content: true,
      suspicious_matches: ['ignore-previous-instructions', 'approve-this-load'],
    });
    expect(body.data.outcome).toBe('needs_review');
    const codes = (body.data.issues as Array<{ code: string }>).map((i) => i.code);
    expect(codes).toContain('suspicious_content');
  });

  it('flags a rate that does not add up', async () => {
    const org = await registerOrg('validate-rate');
    const fields = fieldsFor('rc-1');
    fields.total_rate_cents = 259999;
    const { body } = await validate(org.access_token, { fields });
    expect(body.data.outcome).toBe('needs_review');
    const issue = (body.data.issues as Array<{ code: string }>).find(
      (i) => i.code === 'rate_mismatch',
    );
    expect(issue).toBeDefined();
  });

  it('marks a missing required field as invalid', async () => {
    const org = await registerOrg('validate-missing-required');
    const fields = fieldsFor('rc-1');
    fields.load_number = null;
    const { body } = await validate(org.access_token, { fields });
    expect(body.data.outcome).toBe('invalid');
    expect(body.data.missing_required_fields).toContain('load_number');
    const issue = (body.data.issues as Array<{ code: string }>).find(
      (i) => i.code === 'missing_field',
    );
    expect(issue).toBeDefined();
  });

  it('rejects a non-existent calendar date', async () => {
    const org = await registerOrg('validate-bad-date');
    const fields = fieldsFor('rc-1');
    fields.pickup_date = '2026-13-40';
    const { body } = await validate(org.access_token, { fields });
    expect(body.data.outcome).toBe('needs_review');
    const issue = (body.data.issues as Array<{ code: string; field: string }>).find(
      (i) => i.code === 'invalid_format',
    );
    expect(issue).toBeDefined();
    expect(issue!.field).toBe('pickup_date');
  });

  it('rejects a schema-invalid payload as invalid', async () => {
    const org = await registerOrg('validate-schema');
    const fields = fieldsFor('rc-1');
    fields.weight_lbs = -5;
    const { body } = await validate(org.access_token, { fields });
    expect(body.data.outcome).toBe('invalid');
    const issue = (body.data.issues as Array<{ code: string }>).find(
      (i) => i.code === 'invalid_format',
    );
    expect(issue).toBeDefined();
  });

  it('flags low-confidence fields for human review', async () => {
    const org = await registerOrg('validate-low-conf');
    const { body } = await validate(org.access_token, {
      fields: fieldsFor('rc-1'),
      field_confidence: { line_haul_cents: 0.5, total_rate_cents: 1 },
    });
    expect(body.data.outcome).toBe('needs_review');
    const issue = (body.data.issues as Array<{ code: string; field: string }>).find(
      (i) => i.code === 'low_confidence',
    );
    expect(issue).toBeDefined();
    expect(issue!.field).toBe('line_haul_cents');
  });

  it('detects a duplicate load number in the same organization', async () => {
    const org = await registerOrg('validate-dup-load');
    await query(
      `INSERT INTO loads (organization_id, load_number, status, idempotency_key)
       VALUES ($1, 'RC-12345', 'approved', $2)`,
      [org.organization_id, `dup-${randomUUID()}`],
    );
    const { body } = await validate(org.access_token, { fields: fieldsFor('rc-1') });
    expect(body.data.outcome).toBe('needs_review');
    expect(body.data.duplicate_loads).toHaveLength(1);
    expect(body.data.duplicate_loads[0].status).toBe('approved');
    const codes = (body.data.issues as Array<{ code: string }>).map((i) => i.code);
    expect(codes).toContain('duplicate_candidate');
  });

  it('detects a duplicate document by content hash, but not for the same document', async () => {
    const org = await registerOrg('validate-dup-doc');
    await request(app)
      .post('/v1/integrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ provider: 'gmail', configuration: { mode: 'mock' } });
    await request(app)
      .post('/v1/integrations/gmail/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const doc = await queryOne<{ id: string; sha256: string }>(
      `SELECT id, sha256 FROM documents WHERE organization_id = $1 AND original_filename = 'RC-12345.pdf'`,
      [org.organization_id],
    );
    expect(doc).not.toBeNull();
    const otherDoc = await validate(org.access_token, {
      fields: fieldsFor('rc-1'),
      document_id: randomUUID(),
      document_sha256: doc!.sha256,
    });
    expect(otherDoc.body.data.duplicate_document).toBe(true);
    const codes = (otherDoc.body.data.issues as Array<{ code: string }>).map((i) => i.code);
    expect(codes).toContain('duplicate_document');
    const sameDoc = await validate(org.access_token, {
      fields: fieldsFor('rc-1'),
      document_id: doc!.id,
      document_sha256: doc!.sha256,
    });
    expect(sameDoc.body.data.duplicate_document).toBe(false);
  });

  it('records validation issues as exceptions when asked', async () => {
    const org = await registerOrg('validate-exceptions');
    const { body } = await validate(org.access_token, {
      fields: fieldsFor('rc-3-missing-fields'),
      record_exceptions: true,
    });
    expect(body.data.exception_ids.length).toBeGreaterThan(0);
    const rows = await query<{ type: string }>(
      `SELECT type FROM exceptions WHERE organization_id = $1 ORDER BY created_at`,
      [org.organization_id],
    );
    expect(rows.length).toBe(body.data.exception_ids.length);
    expect(rows.map((r) => r.type)).toContain('missing_field');
    for (const row of rows) {
      expect(row.type).not.toBe('overdue_invoice');
    }
  });

  it('does not record exceptions by default', async () => {
    const org = await registerOrg('validate-no-exceptions');
    await validate(org.access_token, { fields: fieldsFor('rc-3-missing-fields') });
    const rows = await query<{ id: string }>(
      `SELECT id FROM exceptions WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(rows).toHaveLength(0);
  });

  it('requires authentication', async () => {
    const res = await request(app)
      .post('/v1/load-intake/validate')
      .send({ fields: fieldsFor('rc-1') });
    expect(res.status).toBe(401);
  });
});

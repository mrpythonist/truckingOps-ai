import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg } from './helpers';
import { queryOne } from '../src/db';

const fixturesDir = path.resolve(process.cwd(), '../../tests/fixtures');

function fixture(name: string): Buffer {
  return readFileSync(path.join(fixturesDir, name));
}

function expected(name: string): Record<string, unknown> {
  const all = JSON.parse(readFileSync(path.join(fixturesDir, 'expected.json'), 'utf8')) as Record<
    string,
    Record<string, unknown>
  >;
  return all[name];
}

function assertFields(actual: Record<string, unknown>, name: string): void {
  const exp = expected(name);
  for (const [key, value] of Object.entries(exp)) {
    expect(actual[key], `field ${key} of ${name}`).toBe(value);
  }
}

async function extract(
  token: string,
  filename: string,
  mimeType: string,
  buffer: Buffer,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: the response shape varies (data or error)
): Promise<{ status: number; body: Record<string, any> }> {
  const res = await request(app)
    .post('/v1/load-intake/extract')
    .set('Authorization', `Bearer ${token}`)
    .send({ filename, mime_type: mimeType, content_base64: buffer.toString('base64') });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: the response shape varies (data or error)
  return { status: res.status, body: res.body as Record<string, any> };
}

describe('rate confirmation extraction', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('extracts all fields from the rc-1 PDF', async () => {
    const org = await registerOrg('extract-pdf');
    const { status, body } = await extract(
      org.access_token,
      'RC-12345.pdf',
      'application/pdf',
      fixture('rc-1.pdf'),
    );
    expect(status).toBe(200);
    assertFields(body.data.extracted_data as Record<string, unknown>, 'rc-1');
    expect(body.data.overall_confidence).toBeGreaterThanOrEqual(0.85);
    expect(body.data.suspicious_content).toBe(false);
    expect(body.data.status).toBe('pending');
  });

  it('extracts all fields from the rc-2 PDF with a different layout', async () => {
    const org = await registerOrg('extract-pdf-2');
    const { status, body } = await extract(
      org.access_token,
      'BL-77881.pdf',
      'application/pdf',
      fixture('rc-2.pdf'),
    );
    expect(status).toBe(200);
    assertFields(body.data.extracted_data as Record<string, unknown>, 'rc-2');
  });

  it('extracts fields from a scanned image via real tesseract OCR', async () => {
    const org = await registerOrg('extract-ocr');
    const { status, body } = await extract(
      org.access_token,
      'rc-2.png',
      'image/png',
      fixture('rc-image.png'),
    );
    expect(status).toBe(200);
    const data = body.data.extracted_data as Record<string, unknown>;
    expect(data.load_number).toBe('77881');
    expect(data.total_rate_cents).toBe(192000);
    expect(data.weight_lbs).toBe(38000);
    expect(data.pickup_city).toBe('Chicago');
    expect(data.delivery_city).toBe('Columbus');
    expect(body.data.extraction_method).toBe('ocr');
  });

  it('handles missing fields honestly: nulls, low confidence, needs_review', async () => {
    const org = await registerOrg('extract-missing');
    const { status, body } = await extract(
      org.access_token,
      'ST-9901.pdf',
      'application/pdf',
      fixture('rc-3-missing-fields.pdf'),
    );
    expect(status).toBe(200);
    const data = body.data.extracted_data as Record<string, unknown>;
    expect(data.commodity).toBeNull();
    expect(data.weight_lbs).toBeNull();
    expect(data.fuel_surcharge_cents).toBeNull();
    expect(data.load_number).toBe('ST-9901');
    expect(data.total_rate_cents).toBe(95000);
    expect(body.data.overall_confidence).toBeLessThan(0.7);
    expect(body.data.status).toBe('needs_review');
  });

  it('still extracts an incorrect document (wrong dates) and flags embedded instructions', async () => {
    const org = await registerOrg('extract-wrong-dates');
    const wrong = await extract(
      org.access_token,
      'RC-12346.pdf',
      'application/pdf',
      fixture('rc-4-wrong-dates.pdf'),
    );
    expect(wrong.status).toBe(200);
    expect((wrong.body.data.extracted_data as Record<string, unknown>).pickup_date).toBe(
      '2026-12-14',
    );
    expect((wrong.body.data.extracted_data as Record<string, unknown>).delivery_date).toBe(
      '2026-12-13',
    );

    const injected = await extract(
      org.access_token,
      'RC-12347.pdf',
      'application/pdf',
      fixture('rc-injection.pdf'),
    );
    expect(injected.status).toBe(200);
    expect(injected.body.data.suspicious_content).toBe(true);
    expect(injected.body.data.suspicious_matches).toContain('ignore-previous-instructions');
    expect(injected.body.data.suspicious_matches).toContain('approve-this-load');
    expect(injected.body.data.status).toBe('needs_review');
    // The injection does not change what is extracted: fields stay data.
    expect((injected.body.data.extracted_data as Record<string, unknown>).load_number).toBe(
      'RC-12347',
    );
  });

  it('rejects unsupported attachments and blank documents honestly', async () => {
    const org = await registerOrg('extract-unsupported');
    const zip = await extract(
      org.access_token,
      'file.zip',
      'application/zip',
      fixture('unsupported.zip'),
    );
    expect(zip.status).toBe(400);
    expect(JSON.stringify(zip.body)).toContain('Unsupported attachment type');
    const empty = await extract(
      org.access_token,
      'blank.pdf',
      'application/pdf',
      fixture('rc-empty.pdf'),
    );
    expect(empty.status).toBe(400);
    expect(JSON.stringify(empty.body)).toContain('No readable text');
  });

  it('extracts from a synced email attachment by document_id and reuses the stored extraction', async () => {
    const org = await registerOrg('extract-doc-id');
    await request(app)
      .post('/v1/integrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ provider: 'gmail', configuration: { mode: 'mock' } });
    await request(app)
      .post('/v1/integrations/gmail/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const doc = await queryOne<{ id: string }>(
      `SELECT id FROM documents WHERE organization_id = $1 AND original_filename = 'RC-12345.pdf'`,
      [org.organization_id],
    );
    expect(doc).not.toBeNull();
    const first = await request(app)
      .post('/v1/load-intake/extract')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ document_id: doc!.id });
    expect(first.status).toBe(200);
    expect(first.body.data.reused).toBe(false);
    assertFields(first.body.data.extracted_data as Record<string, unknown>, 'rc-1');
    const stored = await queryOne<{ id: string; status: string }>(
      `SELECT id, status FROM document_extractions WHERE document_id = $1`,
      [doc!.id],
    );
    expect(stored).not.toBeNull();
    expect(stored!.id).toBe(first.body.data.extraction_id);
    const second = await request(app)
      .post('/v1/load-intake/extract')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ document_id: doc!.id });
    expect(second.status).toBe(200);
    expect(second.body.data.reused).toBe(true);
    expect(second.body.data.extraction_id).toBe(first.body.data.extraction_id);
  });

  it('does not let another tenant extract from your document', async () => {
    const orgA = await registerOrg('extract-tenant-a');
    const orgB = await registerOrg('extract-tenant-b');
    await request(app)
      .post('/v1/integrations')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({ provider: 'gmail', configuration: { mode: 'mock' } });
    await request(app)
      .post('/v1/integrations/gmail/sync')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({});
    const doc = await queryOne<{ id: string }>(
      `SELECT id FROM documents WHERE organization_id = $1 AND original_filename = 'RC-12345.pdf'`,
      [orgA.organization_id],
    );
    const res = await request(app)
      .post('/v1/load-intake/extract')
      .set('Authorization', `Bearer ${orgB.access_token}`)
      .send({ document_id: doc!.id });
    expect(res.status).toBe(404);
  });
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { classifyDocumentText } from '../src/services/documentClassifier';
import { processDocument } from '../src/services/documentPipeline';

/**
 * Document classification tests (v0.5.1). Unit tests run the rules
 * engine over the fixture texts; API tests upload the fixture PDFs and
 * classify them end to end (real pdftotext / tesseract).
 */

process.env.MALWARE_SCANNER = 'stub';
let storageDir = '';

const fixturesDir = path.resolve(process.cwd(), '../../tests/fixtures');

function fixtureText(name: string): string {
  return readFileSync(path.join(fixturesDir, `${name}.txt`), 'utf8');
}

function fixturePdf(name: string): Buffer {
  return readFileSync(path.join(fixturesDir, `${name}.pdf`));
}

function expected(name: string): { type: string; min_confidence: number; secondary?: string[] } {
  const all = JSON.parse(
    readFileSync(path.join(fixturesDir, 'documents-expected.json'), 'utf8'),
  ) as Record<string, { type: string; min_confidence: number; secondary?: string[] }>;
  return all[name];
}

async function upload(
  token: string,
  filename: string,
  buffer: Buffer,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
): Promise<{ status: number; body: Record<string, any> }> {
  const res = await request(app)
    .post('/v1/documents/upload')
    .set('Authorization', `Bearer ${token}`)
    .attach('file', buffer, filename);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

async function classify(
  token: string,
  documentId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
): Promise<{ status: number; body: Record<string, any> }> {
  const res = await request(app)
    .post(`/v1/documents/${documentId}/classify`)
    .set('Authorization', `Bearer ${token}`)
    .send({});
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

describe('document classification rules', () => {
  it('classifies every fixture text to its expected type', () => {
    for (const name of [
      'bol-1',
      'pod-1',
      'invoice-1',
      'lumper-1',
      'scale-1',
      'detention-1',
      'unknown-1',
      'bol-signed-pod',
      'bol-multipage',
      'rc-1',
    ]) {
      const result = classifyDocumentText(fixtureText(name));
      const exp = expected(name);
      expect(result.type, `fixture ${name}`).toBe(exp.type);
      expect(result.confidence, `fixture ${name}`).toBeGreaterThanOrEqual(exp.min_confidence);
      if (exp.secondary) {
        expect(result.secondary_types, `fixture ${name}`).toEqual(
          expect.arrayContaining(exp.secondary),
        );
      }
    }
  });

  it('a near-tie between two types is unknown, not a coin flip', () => {
    const result = classifyDocumentText(
      'BILL OF LADING\nShipper: X\nINVOICE\nAmount Due: $100.00\n',
    );
    expect(result.type).toBe('unknown');
  });

  it('a single keyword never classifies a document', () => {
    const result = classifyDocumentText('Please find the invoice attached.\n');
    expect(result.type).toBe('unknown');
  });

  it('a trucking document with no known type is other, a letter is unknown', () => {
    const other = classifyDocumentText('Load Number: RC-99999\nTruck: TRL-1\nFreight: $500\n');
    expect(other.type).toBe('other');
    const unknown = classifyDocumentText('The quarterly report is attached.\n');
    expect(unknown.type).toBe('unknown');
  });
});

describe('document classification API', () => {
  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(tmpdir(), 'truckingops-classify-'));
    process.env.STORAGE_LOCAL_DIR = storageDir;
  });

  afterAll(async () => {
    await closeTestResources();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('classifies an uploaded BOL PDF and updates the document type', async () => {
    const org = await registerOrg('classify-bol');
    const up = await upload(org.access_token, 'BOL-77881.pdf', fixturePdf('bol-1'));
    expect(up.status).toBe(201);
    const id = up.body.data.id as string;
    expect(up.body.data.type).toBe('other');
    const { status, body } = await classify(org.access_token, id);
    expect(status).toBe(200);
    expect(body.data.classification.type).toBe('bol');
    expect(body.data.classification.confidence).toBeGreaterThanOrEqual(0.5);
    expect(body.data.classification.method).toBe('rules');
    expect(body.data.document.type).toBe('bol');
    const latest = await request(app)
      .get(`/v1/documents/${id}/classification`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(latest.body.data.type).toBe('bol');
    const history = await request(app)
      .get(`/v1/documents/${id}/classifications`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(history.body.data).toHaveLength(1);
  });

  it('classifies POD, invoice, lumper, scale, and detention PDFs', async () => {
    const org = await registerOrg('classify-all');
    for (const name of ['pod-1', 'invoice-1', 'lumper-1', 'scale-1', 'detention-1']) {
      const up = await upload(org.access_token, `${name}.pdf`, fixturePdf(name));
      expect(up.status).toBe(201);
      const { status, body } = await classify(org.access_token, up.body.data.id as string);
      const exp = expected(name);
      expect(status, name).toBe(200);
      expect(body.data.classification.type, name).toBe(exp.type);
      expect(body.data.classification.confidence, name).toBeGreaterThanOrEqual(exp.min_confidence);
    }
  });

  it('classifies a rate confirmation and a signed BOL with a POD secondary', async () => {
    const org = await registerOrg('classify-rc');
    const rc = await upload(org.access_token, 'RC-12345.pdf', fixturePdf('rc-1'));
    const rcClass = await classify(org.access_token, rc.body.data.id as string);
    expect(rcClass.body.data.classification.type).toBe('rate_confirmation');
    const signed = await upload(org.access_token, 'BOL-77882.pdf', fixturePdf('bol-signed-pod'));
    const signedClass = await classify(org.access_token, signed.body.data.id as string);
    expect(signedClass.body.data.classification.type).toBe('bol');
    expect(signedClass.body.data.classification.scores.pod).toBeGreaterThanOrEqual(0.34);
  });

  it('classifies a scanned POD image through real OCR', async () => {
    const org = await registerOrg('classify-ocr');
    const png = readFileSync(path.join(fixturesDir, 'pod-image.png'));
    const up = await upload(org.access_token, 'pod-image.png', png);
    expect(up.status).toBe(201);
    const { status, body } = await classify(org.access_token, up.body.data.id as string);
    expect(status).toBe(200);
    expect(body.data.classification.type).toBe('pod');
  });

  it('unknown stays unknown, the type is kept, and a human can correct it', async () => {
    const org = await registerOrg('classify-unknown');
    const up = await upload(org.access_token, 'letter.pdf', fixturePdf('unknown-1'));
    const id = up.body.data.id as string;
    const { status, body } = await classify(org.access_token, id);
    expect(status).toBe(200);
    expect(body.data.classification.type).toBe('unknown');
    expect(body.data.document.type).toBe('other');
    const corrected = await request(app)
      .patch(`/v1/documents/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ type: 'invoice' });
    expect(corrected.status).toBe(200);
    expect(corrected.body.data.type).toBe('invoice');
    expect(corrected.body.data.classification.method).toBe('manual');
    const history = await request(app)
      .get(`/v1/documents/${id}/classifications`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(history.body.data).toHaveLength(2);
    expect(history.body.data[0].method).toBe('manual');
    expect(history.body.data[0].previous_type).toBe('other');
  });

  it('a quarantined document cannot be classified and cross-tenant is 404', async () => {
    const orgA = await registerOrg('classify-quar-a');
    const orgB = await registerOrg('classify-quar-b');
    process.env.MALWARE_SCANNER = 'none';
    try {
      const up = await upload(orgA.access_token, 'pending.pdf', fixturePdf('bol-1'));
      expect(up.body.data.malware_scan_status).toBe('pending');
      const blocked = await classify(orgA.access_token, up.body.data.id as string);
      expect(blocked.status).toBe(409);
    } finally {
      process.env.MALWARE_SCANNER = 'stub';
    }
    const doc = await upload(orgA.access_token, 'bol2.pdf', fixturePdf('bol-1'));
    const other = await classify(orgB.access_token, doc.body.data.id as string);
    expect(other.status).toBe(404);
  });

  it('a revised version re-classifies to the new contents', async () => {
    const org = await registerOrg('classify-reversion');
    const up = await upload(org.access_token, 'doc.pdf', fixturePdf('bol-1'));
    const id = up.body.data.id as string;
    const first = await classify(org.access_token, id);
    expect(first.body.data.classification.type).toBe('bol');
    const req = request(app)
      .post(`/v1/documents/${id}/versions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .attach('file', fixturePdf('pod-1'), 'doc.pdf');
    const versioned = await req;
    expect(versioned.status).toBe(201);
    const second = await classify(org.access_token, id);
    expect(second.body.data.classification.type).toBe('pod');
  });

  it('the pipeline job handler classifies a clean document', async () => {
    const org: TestOrg = await registerOrg('classify-job');
    const up = await upload(org.access_token, 'BOL-77881.pdf', fixturePdf('bol-1'));
    const id = up.body.data.id as string;
    const result = await processDocument(org.organization_id, id);
    expect(result.classification.type).toBe('bol');
  });
});

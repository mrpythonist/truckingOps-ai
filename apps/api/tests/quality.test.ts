import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { classifyDocumentText } from '../src/services/documentClassifier';
import {
  extractDocumentFields,
  validateDocumentExtraction,
  type ExtractableType,
} from '../src/services/documentExtractors';

/**
 * Document agent quality battery (v0.5.5): the fixture dataset from
 * tests/fixtures, exercised end to end through the API — scanned PDFs,
 * image-quality variations, multi-page documents, incorrect documents,
 * and unreadable files. Expected values come from
 * documents-expected.json, measured by
 * scripts/measure-document-agent.ts; the tests below pin the outcomes
 * the measurement reported (classification 20/20, field accuracy
 * 205/206, outcomes 18/18, pages 18/18 on 2026-12-04).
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

function fixturePng(name: string): Buffer {
  return readFileSync(path.join(fixturesDir, `${name}.png`));
}

type ExpectedFixture = {
  type: string;
  min_confidence: number;
  secondary?: string[];
  expected_outcome?: string;
  expected_pages?: number;
  expected_extraction?: Record<string, unknown>;
};

function expected(name: string): ExpectedFixture {
  const all = JSON.parse(
    readFileSync(path.join(fixturesDir, 'documents-expected.json'), 'utf8'),
  ) as Record<string, ExpectedFixture>;
  return all[name];
}

let org: TestOrg;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
type ApiResponse = { status: number; body: Record<string, any> };

async function upload(token: string, filename: string, buffer: Buffer): Promise<ApiResponse> {
  const res = await request(app)
    .post('/v1/documents/upload')
    .set('Authorization', `Bearer ${token}`)
    .attach('file', buffer, filename);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

async function callApi(token: string, method: 'post' | 'get', url: string): Promise<ApiResponse> {
  const req = request(app)[method](url).set('Authorization', `Bearer ${token}`);
  const res = method === 'post' ? await req.send({}) : await req;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

/** Upload + classify + extract; returns the extraction status and data. */
async function extractViaApi(
  filename: string,
  buffer: Buffer,
): Promise<{ status: string; data: Record<string, unknown> }> {
  const up = await upload(org.access_token, filename, buffer);
  expect(up.status).toBe(201);
  const docId = up.body.data.id as string;
  const classified = await callApi(org.access_token, 'post', `/v1/documents/${docId}/classify`);
  expect(classified.status).toBe(200);
  const extracted = await callApi(org.access_token, 'post', `/v1/documents/${docId}/extract`);
  expect(extracted.status).toBe(200);
  return {
    status: extracted.body.data.extraction.status as string,
    data: extracted.body.data.extraction.extracted_data as Record<string, unknown>,
  };
}

beforeAll(async () => {
  storageDir = await mkdtemp(path.join(tmpdir(), 'truckingops-storage-'));
  process.env.STORAGE_LOCAL_DIR = storageDir;
  org = await registerOrg('qual');
});

afterAll(async () => {
  await closeTestResources();
  if (storageDir) await rm(storageDir, { recursive: true, force: true });
});

describe('document agent quality (unit)', () => {
  it.each(['bol-3page', 'invoice-wrong-total', 'scale-mismatch', 'pod-unsigned'])(
    'classifies %s to its expected type',
    (name) => {
      const exp = expected(name);
      const result = classifyDocumentText(fixtureText(name));
      expect(result.type).toBe(exp.type);
      expect(result.confidence).toBeGreaterThanOrEqual(exp.min_confidence);
    },
  );

  it('a restaurant receipt is unknown, not a forced trucking type', () => {
    const result = classifyDocumentText(fixtureText('receipt-nontucking'));
    expect(result.type).toBe('unknown');
  });

  it.each(['invoice-wrong-total', 'scale-mismatch', 'pod-unsigned', 'bol-3page'])(
    'extracts %s to its expected fields and outcome',
    (name) => {
      const exp = expected(name);
      const result = extractDocumentFields(exp.type as ExtractableType, fixtureText(name)) as {
        fields: Record<string, unknown>;
      };
      for (const [key, value] of Object.entries(exp.expected_extraction ?? {})) {
        expect(result.fields[key], `${name}.${key}`).toEqual(value);
      }
      const validation = validateDocumentExtraction(exp.type as ExtractableType, result.fields);
      expect(validation.outcome).toBe(exp.expected_outcome);
    },
  );

  it('a blank "Received by" line is no receiver name, and no signature', () => {
    const result = extractDocumentFields('pod', fixtureText('pod-unsigned')) as {
      fields: Record<string, unknown>;
    };
    expect(result.fields.receiver_name).toBeNull();
    expect(result.fields.signature_present).toBe(false);
  });

  it('a blank signature line does not swallow the next line as a signature', () => {
    // The v0.5.5 bug: `\s*` after "Shipper Signature:" crossed the
    // newline, so the next line ("Pickup: ...") counted as a signature.
    const text = [
      'BILL OF LADING (SYNTHETIC TEST FIXTURE)',
      'Shipper Signature:',
      'Pickup: Dallas, TX on 2026-12-10',
    ].join('\n');
    const result = extractDocumentFields('bol', text) as {
      fields: Record<string, unknown>;
    };
    expect(result.fields.shipper_signature_present).toBe(false);
  });
});

describe('document agent quality (API)', () => {
  it('reads a scanned (image-only) PDF through the OCR fallback', async () => {
    const { status, data } = await extractViaApi('bol-scanned.pdf', fixturePdf('bol-scanned'));
    expect(status).toBe('validated');
    expect(data.text_method).toBe('pdf-ocr');
    expect(data.page_count).toBe(1);
    const fields = data.fields as Record<string, unknown>;
    const exp = expected('bol-scanned');
    for (const [key, value] of Object.entries(exp.expected_extraction ?? {})) {
      expect(fields[key], `bol-scanned.${key}`).toEqual(value);
    }
  });

  it('reads a low-resolution POD photo with all fields intact', async () => {
    const { status, data } = await extractViaApi('pod-lowres.png', fixturePng('pod-lowres'));
    expect(status).toBe('validated');
    expect(data.text_method).toBe('ocr');
    const fields = data.fields as Record<string, unknown>;
    const exp = expected('pod-lowres');
    for (const [key, value] of Object.entries(exp.expected_extraction ?? {})) {
      expect(fields[key], `pod-lowres.${key}`).toEqual(value);
    }
  });

  it('reads a noisy POD photo: the delivery stop survives, the free-text condition carries the OCR noise', async () => {
    const { status, data } = await extractViaApi('pod-noisy.png', fixturePng('pod-noisy'));
    expect(status).toBe('validated');
    const fields = data.fields as Record<string, unknown>;
    expect(fields.delivery_city).toBe('Atlanta');
    expect(fields.delivery_state).toBe('GA');
    expect(fields.receiver_name).toBe('J. Martinez');
    // The noise is in the OCR text, so the extractor reports it as-is
    // instead of silently "fixing" it: a human sees it in review.
    expect(fields.condition).toBe('Good, no: damage noted');
  });

  it('extracts a three-page BOL with fields split across pages', async () => {
    const { status, data } = await extractViaApi('bol-3page.pdf', fixturePdf('bol-3page'));
    expect(status).toBe('validated');
    expect(data.page_count).toBe(3);
    const fields = data.fields as Record<string, unknown>;
    expect(fields.pickup_date).toBe('2026-12-10');
    expect(fields.delivery_date).toBe('2026-12-12');
    expect(fields.bol_number).toBe('BOL-77886');
  });

  it('flags incorrect documents as needs_review instead of correcting them', async () => {
    const invoice = await extractViaApi(
      'invoice-wrong-total.pdf',
      fixturePdf('invoice-wrong-total'),
    );
    expect(invoice.status).toBe('needs_review');
    expect((invoice.data.fields as Record<string, unknown>).amount_due_cents).toBe(270000);
    const scale = await extractViaApi('scale-mismatch.pdf', fixturePdf('scale-mismatch'));
    expect(scale.status).toBe('needs_review');
    expect((scale.data.fields as Record<string, unknown>).net_weight_lbs).toBe(43000);
    const pod = await extractViaApi('pod-unsigned.pdf', fixturePdf('pod-unsigned'));
    expect(pod.status).toBe('needs_review');
    const podFields = pod.data.fields as Record<string, unknown>;
    expect(podFields.receiver_name).toBeNull();
    expect(podFields.signature_present).toBe(false);
  });

  it('a non-trucking document stays unknown and cannot be extracted', async () => {
    const up = await upload(
      org.access_token,
      'receipt-nontucking.pdf',
      fixturePdf('receipt-nontucking'),
    );
    expect(up.status).toBe(201);
    const docId = up.body.data.id as string;
    const classified = await callApi(org.access_token, 'post', `/v1/documents/${docId}/classify`);
    expect(classified.body.data.classification.type).toBe('unknown');
    const extracted = await callApi(org.access_token, 'post', `/v1/documents/${docId}/extract`);
    expect(extracted.status).toBe(409);
  });

  it('an unreadable document fails honestly with a 400, not a 500', async () => {
    for (const name of ['bol-corrupt', 'bol-blank']) {
      const up = await upload(org.access_token, `${name}.pdf`, fixturePdf(name));
      expect(up.status).toBe(201);
      const docId = up.body.data.id as string;
      const classified = await callApi(org.access_token, 'post', `/v1/documents/${docId}/classify`);
      expect(classified.status).toBe(400);
      expect(classified.body.error.code).toBe('VALIDATION_ERROR');
    }
  });
});

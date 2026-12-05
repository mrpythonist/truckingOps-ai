import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { query } from '../src/db';
import { processDocument } from '../src/services/documentPipeline';

/**
 * Document matching tests (v0.5.3). API tests upload fixture documents,
 * classify + extract them, and match them to loads created for the test
 * org. Delivered loads are inserted directly (the approval flow that
 * moves a load to `delivered` is covered by the approvals tests).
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

let org: TestOrg;
let loadId = '';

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

async function createLoad(
  token: string,
  loadNumber: string,
  totalRateCents: number,
): Promise<string> {
  const res = await request(app)
    .post('/v1/loads')
    .set('Authorization', `Bearer ${token}`)
    .send({ load_number: loadNumber, total_rate_cents: totalRateCents });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function insertLoad(
  orgId: string,
  loadNumber: string,
  status: string,
  totalRateCents: number | null,
): Promise<string> {
  const rows = await query<{ id: string }>(
    `INSERT INTO loads (organization_id, load_number, status, total_rate_cents, idempotency_key)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [orgId, loadNumber, status, totalRateCents, randomUUID()],
  );
  return rows[0].id;
}

async function postApi(
  token: string,
  url: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
): Promise<{ status: number; body: Record<string, any> }> {
  const res = await request(app).post(url).set('Authorization', `Bearer ${token}`).send({});
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

async function getApi(
  token: string,
  url: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
): Promise<{ status: number; body: Record<string, any> }> {
  const res = await request(app).get(url).set('Authorization', `Bearer ${token}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

async function classifyAndExtract(token: string, docId: string): Promise<void> {
  const c = await postApi(token, `/v1/documents/${docId}/classify`);
  expect(c.status).toBe(200);
  const e = await postApi(token, `/v1/documents/${docId}/extract`);
  expect(e.status).toBe(200);
}

beforeAll(async () => {
  storageDir = await mkdtemp(path.join(tmpdir(), 'truckingops-storage-'));
  process.env.STORAGE_LOCAL_DIR = storageDir;
  org = await registerOrg('match');
  loadId = await createLoad(org.access_token, 'RC-12345', 260000);
});

afterAll(async () => {
  await closeTestResources();
  if (storageDir) await rm(storageDir, { recursive: true, force: true });
});

describe('document matching (API)', () => {
  it('matches a BOL to its load by load number and links the document', async () => {
    const up = await upload(org.access_token, 'bol-1.pdf', fixturePdf('bol-1'));
    // 200 when the same bytes were already uploaded in this org (dedupe).
    expect([200, 201]).toContain(up.status);
    const docId = up.body.data.id as string;
    await classifyAndExtract(org.access_token, docId);
    const matched = await postApi(org.access_token, `/v1/documents/${docId}/match`);
    expect(matched.status).toBe(200);
    expect(matched.body.data.match).not.toBeNull();
    expect(matched.body.data.match.load_id).toBe(loadId);
    expect(matched.body.data.match.match_method).toBe('exact_load_number');
    const detail = await getApi(org.access_token, `/v1/documents/${docId}`);
    expect(detail.body.data.load_id).toBe(loadId);
    const history = await getApi(org.access_token, `/v1/documents/${docId}/matches`);
    expect(history.body.data).toHaveLength(1);
  });

  it('a POD for the wrong load never matches; it opens a wrong_load discrepancy', async () => {
    const text = fixtureText('pod-1').replace('RC-12345', 'RC-99999');
    const up = await upload(org.access_token, 'pod-wrong.txt', Buffer.from(text, 'utf8'));
    // Plain-text upload: the classifier reads the text directly.
    expect(up.status).toBe(201);
    const docId = up.body.data.id as string;
    await classifyAndExtract(org.access_token, docId);
    const matched = await postApi(org.access_token, `/v1/documents/${docId}/match`);
    expect(matched.status).toBe(200);
    expect(matched.body.data.match).toBeNull();
    expect(matched.body.data.discrepancies).toHaveLength(1);
    expect(matched.body.data.discrepancies[0].type).toBe('wrong_load');
    expect(matched.body.data.discrepancies[0].details.load_number).toBe('RC-99999');
    // Re-matching does not open a second row for the same problem.
    const again = await postApi(org.access_token, `/v1/documents/${docId}/match`);
    expect(again.body.data.discrepancies).toHaveLength(1);
  });

  it('a load number shared by two loads is ambiguous and matches neither', async () => {
    const second = await createLoad(org.access_token, 'RC-77777', 100000);
    await createLoad(org.access_token, 'RC-77777', 100000);
    const text = fixtureText('bol-1').replace('RC-12345', 'RC-77777');
    const up = await upload(org.access_token, 'bol-ambig.txt', Buffer.from(text, 'utf8'));
    expect(up.status).toBe(201);
    const docId = up.body.data.id as string;
    await classifyAndExtract(org.access_token, docId);
    const matched = await postApi(org.access_token, `/v1/documents/${docId}/match`);
    expect(matched.body.data.match).toBeNull();
    expect(matched.body.data.discrepancies[0].type).toBe('ambiguous_load_number');
    expect(matched.body.data.discrepancies[0].details.candidate_load_ids).toHaveLength(2);
    expect(second).toBeTruthy();
  });

  it('a second BOL with the same BOL number is flagged as a duplicate', async () => {
    // Self-contained: match the first BOL in this test, then the copy.
    const first = await upload(org.access_token, 'bol-1.pdf', fixturePdf('bol-1'));
    expect([200, 201]).toContain(first.status);
    const firstId = first.body.data.id as string;
    await classifyAndExtract(org.access_token, firstId);
    const firstMatch = await postApi(org.access_token, `/v1/documents/${firstId}/match`);
    expect(firstMatch.body.data.match).not.toBeNull();
    const text = fixtureText('bol-1').replace('Seal #: S-99213', 'Seal #: S-99214');
    const up = await upload(org.access_token, 'bol-1-copy.txt', Buffer.from(text, 'utf8'));
    expect(up.status).toBe(201);
    const docId = up.body.data.id as string;
    await classifyAndExtract(org.access_token, docId);
    const matched = await postApi(org.access_token, `/v1/documents/${docId}/match`);
    expect(matched.body.data.match).not.toBeNull();
    expect(
      matched.body.data.discrepancies.some((d: { type: string }) => d.type === 'duplicate'),
    ).toBe(true);
  });

  it('a POD without a signature is flagged missing_signature on match', async () => {
    const text = fixtureText('pod-1').replace(
      'Receiver Signature: J. Martinez',
      'Receiver Signature: ____________________',
    );
    const up = await upload(org.access_token, 'pod-unsigned.txt', Buffer.from(text, 'utf8'));
    expect(up.status).toBe(201);
    const docId = up.body.data.id as string;
    await classifyAndExtract(org.access_token, docId);
    const matched = await postApi(org.access_token, `/v1/documents/${docId}/match`);
    expect(matched.body.data.match).not.toBeNull();
    expect(
      matched.body.data.discrepancies.some((d: { type: string }) => d.type === 'missing_signature'),
    ).toBe(true);
  });

  it('a document claiming more pages than the file has is flagged missing_page', async () => {
    const up = await upload(org.access_token, 'bol-partial.pdf', fixturePdf('bol-partial'));
    expect(up.status).toBe(201);
    const docId = up.body.data.id as string;
    await classifyAndExtract(org.access_token, docId);
    const matched = await postApi(org.access_token, `/v1/documents/${docId}/match`);
    expect(matched.body.data.match).not.toBeNull();
    expect(
      matched.body.data.discrepancies.some((d: { type: string }) => d.type === 'missing_page'),
    ).toBe(true);
    const missing = matched.body.data.discrepancies.find(
      (d: { type: string }) => d.type === 'missing_page',
    );
    expect(missing.details.declared_pages).toBe(2);
    expect(missing.details.actual_pages).toBe(1);
  });

  it('an invoice total that differs from the load rate is flagged amount_mismatch', async () => {
    const text = fixtureText('invoice-1').replace('Amount Due: $2,600.00', 'Amount Due: $2,700.00');
    const up = await upload(org.access_token, 'invoice-mismatch.txt', Buffer.from(text, 'utf8'));
    expect(up.status).toBe(201);
    const docId = up.body.data.id as string;
    await classifyAndExtract(org.access_token, docId);
    const matched = await postApi(org.access_token, `/v1/documents/${docId}/match`);
    expect(matched.body.data.match).not.toBeNull();
    const mismatch = matched.body.data.discrepancies.find(
      (d: { type: string }) => d.type === 'amount_mismatch',
    );
    expect(mismatch).toBeTruthy();
    expect(mismatch.severity).toBe('warning');
    expect(mismatch.details.amount_due_cents).toBe(270000);
    expect(mismatch.details.load_total_rate_cents).toBe(260000);
  });

  it('matching without an extraction is a 409', async () => {
    // A fresh document (different bytes from the earlier bol-1 upload,
    // so the SHA-256 dedupe does not return the already-extracted one).
    const text = fixtureText('bol-1').replace('Paper products', 'Paper goods');
    const up = await upload(org.access_token, 'bol-fresh.txt', Buffer.from(text, 'utf8'));
    expect(up.status).toBe(201);
    const matched = await postApi(org.access_token, `/v1/documents/${up.body.data.id}/match`);
    expect(matched.status).toBe(409);
  });

  it('cross-tenant matching is a 404', async () => {
    const other = await registerOrg('match2');
    const up = await upload(org.access_token, 'bol-1.pdf', fixturePdf('bol-1'));
    expect([200, 201]).toContain(up.status);
    const matched = await postApi(other.access_token, `/v1/documents/${up.body.data.id}/match`);
    expect(matched.status).toBe(404);
  });

  it('paperwork shows a signed BOL satisfying the POD requirement', async () => {
    const deliveredId = await insertLoad(org.organization_id, 'RC-55555', 'delivered', 260000);
    const text = fixtureText('bol-signed-pod').replace('RC-12345', 'RC-55555');
    const up = await upload(org.access_token, 'bol-signed-pod.txt', Buffer.from(text, 'utf8'));
    expect(up.status).toBe(201);
    const docId = up.body.data.id as string;
    await classifyAndExtract(org.access_token, docId);
    const matched = await postApi(org.access_token, `/v1/documents/${docId}/match`);
    expect(matched.body.data.match).not.toBeNull();
    const paperwork = await getApi(org.access_token, `/v1/loads/${deliveredId}/paperwork`);
    expect(paperwork.status).toBe(200);
    const podItem = paperwork.body.data.items.find((i: { type: string }) => i.type === 'pod');
    expect(podItem.required).toBe(true);
    expect(podItem.satisfied).toBe(true);
    expect(podItem.document_ids).toEqual([docId]);
  });

  it('paperwork flags a delivered load with no POD as missing_pod', async () => {
    const deliveredId = await insertLoad(org.organization_id, 'RC-66666', 'delivered', 260000);
    const refreshed = await postApi(
      org.access_token,
      `/v1/loads/${deliveredId}/discrepancies/refresh`,
    );
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.some((d: { type: string }) => d.type === 'missing_pod')).toBe(true);
    const paperwork = await getApi(org.access_token, `/v1/loads/${deliveredId}/paperwork`);
    const podItem = paperwork.body.data.items.find((i: { type: string }) => i.type === 'pod');
    expect(podItem.required).toBe(true);
    expect(podItem.satisfied).toBe(false);
    expect(
      paperwork.body.data.discrepancies.some((d: { type: string }) => d.type === 'missing_pod'),
    ).toBe(true);
    const bolItem = paperwork.body.data.items.find((i: { type: string }) => i.type === 'bol');
    expect(bolItem.required).toBe(true);
    expect(bolItem.satisfied).toBe(false);
  });

  it('the discrepancy queue lists, resolves, and dismisses', async () => {
    const list = await getApi(org.access_token, '/v1/discrepancies?status=open');
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThan(0);
    const wrong = list.body.data.find((d: { type: string }) => d.type === 'wrong_load');
    expect(wrong).toBeTruthy();
    const resolved = await postApi(org.access_token, `/v1/discrepancies/${wrong.id}/resolve`);
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe('resolved');
    const again = await postApi(org.access_token, `/v1/discrepancies/${wrong.id}/resolve`);
    expect(again.status).toBe(404);
    const duplicate = list.body.data.find((d: { type: string }) => d.type === 'duplicate');
    if (duplicate) {
      const dismissed = await postApi(
        org.access_token,
        `/v1/discrepancies/${duplicate.id}/dismiss`,
      );
      expect(dismissed.body.data.status).toBe('dismissed');
    }
  });

  it('the pipeline job classifies, extracts, and matches in one run', async () => {
    const up = await upload(org.access_token, 'invoice-1.pdf', fixturePdf('invoice-1'));
    const docId = up.body.data.id as string;
    const result = await processDocument(org.organization_id, docId);
    expect(result.classification.type).toBe('invoice');
    expect(result.extraction).not.toBeNull();
    expect(result.match).not.toBeNull();
    expect(result.match!.load_id).toBe(loadId);
  });
});

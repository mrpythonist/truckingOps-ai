import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { query } from '../src/db';

/**
 * Tenant isolation battery (v0.5.5): every document surface must be
 * invisible across tenants — a document, classification, extraction,
 * match, discrepancy, or collection task from org A is a 404 (or
 * absent from lists) for org B, never a leak and never a 403 that
 * confirms the record exists.
 */

process.env.MALWARE_SCANNER = 'stub';
let storageDir = '';

const fixturesDir = path.resolve(process.cwd(), '../../tests/fixtures');

let orgA: TestOrg;
let orgB: TestOrg;
let docId = '';
let loadId = '';
let discrepancyId = '';
let taskId = '';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
type ApiResponse = { status: number; body: Record<string, any> };

async function postApi(
  token: string,
  url: string,
  body: Record<string, unknown> = {},
): Promise<ApiResponse> {
  const res = await request(app).post(url).set('Authorization', `Bearer ${token}`).send(body);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

async function getApi(token: string, url: string): Promise<ApiResponse> {
  const res = await request(app).get(url).set('Authorization', `Bearer ${token}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

async function deleteApi(token: string, url: string): Promise<ApiResponse> {
  const res = await request(app).delete(url).set('Authorization', `Bearer ${token}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

beforeAll(async () => {
  storageDir = await mkdtemp(path.join(tmpdir(), 'truckingops-storage-'));
  process.env.STORAGE_LOCAL_DIR = storageDir;
  orgA = await registerOrg('iso-a');
  orgB = await registerOrg('iso-b');

  // Org A: a delivered load RC-12345 and a BOL for it, classified,
  // extracted, and matched, with the missing-POD discrepancy and a
  // collection task open. Org B has nothing.
  const loads = await query<{ id: string }>(
    `INSERT INTO loads (organization_id, load_number, status, total_rate_cents, idempotency_key)
     VALUES ($1, 'RC-12345', 'delivered', 260000, $2) RETURNING id`,
    [orgA.organization_id, randomUUID()],
  );
  loadId = loads[0].id;
  const text = readFileSync(path.join(fixturesDir, 'bol-1.txt'), 'utf8');
  const up = await request(app)
    .post('/v1/documents/upload')
    .set('Authorization', `Bearer ${orgA.access_token}`)
    .attach('file', Buffer.from(text, 'utf8'), 'bol-1.txt');
  expect(up.status).toBe(201);
  docId = up.body.data.id as string;
  await postApi(orgA.access_token, `/v1/documents/${docId}/classify`);
  await postApi(orgA.access_token, `/v1/documents/${docId}/extract`);
  await postApi(orgA.access_token, `/v1/documents/${docId}/match`);
  await postApi(orgA.access_token, `/v1/loads/${loadId}/discrepancies/refresh`);
  const discrepancies = await getApi(
    orgA.access_token,
    `/v1/discrepancies?load_id=${loadId}&status=open`,
  );
  const missingPod = discrepancies.body.data.find(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test data shape
    (d: any) => d.type === 'missing_pod',
  );
  expect(missingPod).toBeDefined();
  discrepancyId = missingPod.id as string;
  const generated = await postApi(orgA.access_token, '/v1/collection-tasks/generate', {
    load_id: loadId,
  });
  expect(generated.status).toBe(200);
  // The BOL is already matched, so only rate_confirmation and pod are
  // missing (2 tasks, not 3).
  expect(generated.body.data.created).toHaveLength(2);
  taskId = generated.body.data.created.find(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test data shape
    (t: any) => t.document_type === 'pod',
  ).id as string;
});

afterAll(async () => {
  await closeTestResources();
  if (storageDir) await rm(storageDir, { recursive: true, force: true });
});

describe('tenant isolation', () => {
  it('org B cannot read, classify, extract, match, or delete org A documents', async () => {
    for (const [method, url] of [
      ['get', `/v1/documents/${docId}`],
      ['post', `/v1/documents/${docId}/classify`],
      ['post', `/v1/documents/${docId}/extract`],
      ['post', `/v1/documents/${docId}/match`],
      ['get', `/v1/documents/${docId}/classification`],
      ['get', `/v1/documents/${docId}/extraction`],
      ['get', `/v1/documents/${docId}/matches`],
    ] as const) {
      const res =
        method === 'get'
          ? await getApi(orgB.access_token, url)
          : await postApi(orgB.access_token, url);
      expect(res.status, `${method} ${url}`).toBe(404);
    }
    const deleted = await deleteApi(orgB.access_token, `/v1/documents/${docId}`);
    expect(deleted.status).toBe(404);
    // And org A's document is still there afterwards.
    const stillThere = await getApi(orgA.access_token, `/v1/documents/${docId}`);
    expect(stillThere.status).toBe(200);
  });

  it('org B document lists never contain org A documents', async () => {
    const list = await getApi(orgB.access_token, '/v1/documents');
    expect(list.status).toBe(200);
    expect(list.body.data.some((d: { id: string }) => d.id === docId)).toBe(false);
  });

  it('org B cannot see org A loads, paperwork, or collection summaries', async () => {
    expect((await getApi(orgB.access_token, `/v1/loads/${loadId}`)).status).toBe(404);
    expect((await getApi(orgB.access_token, `/v1/loads/${loadId}/paperwork`)).status).toBe(404);
    expect((await getApi(orgB.access_token, `/v1/loads/${loadId}/collection`)).status).toBe(404);
  });

  it('org B cannot see or resolve org A discrepancies', async () => {
    const list = await getApi(orgB.access_token, '/v1/discrepancies');
    expect(list.status).toBe(200);
    expect(list.body.data.some((d: { id: string }) => d.id === discrepancyId)).toBe(false);
    const resolved = await postApi(orgB.access_token, `/v1/discrepancies/${discrepancyId}/resolve`);
    expect(resolved.status).toBe(404);
    const dismissed = await postApi(
      orgB.access_token,
      `/v1/discrepancies/${discrepancyId}/dismiss`,
    );
    expect(dismissed.status).toBe(404);
  });

  it('org B cannot see, open, or approve org A collection tasks', async () => {
    const list = await getApi(orgB.access_token, '/v1/collection-tasks');
    expect(list.status).toBe(200);
    expect(list.body.data.some((t: { id: string }) => t.id === taskId)).toBe(false);
    expect((await getApi(orgB.access_token, `/v1/collection-tasks/${taskId}`)).status).toBe(404);
    expect(
      (await postApi(orgB.access_token, `/v1/collection-tasks/${taskId}/message/approve`)).status,
    ).toBe(404);
  });
});

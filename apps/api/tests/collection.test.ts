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
 * Document collection tests (v0.5.4). Each test builds its own delivered
 * load (so tests are independent of run order) and asserts the task
 * lifecycle for it. No mail provider is wired, so nothing is ever sent:
 * the tests assert drafts, approval, and tracking only.
 */

process.env.MALWARE_SCANNER = 'stub';
let storageDir = '';

const fixturesDir = path.resolve(process.cwd(), '../../tests/fixtures');

function fixtureText(name: string): string {
  return readFileSync(path.join(fixturesDir, `${name}.txt`), 'utf8');
}

let org: TestOrg;
let driverId = '';
let brokerId = '';

async function insertLoad(
  orgId: string,
  loadNumber: string,
  status: string,
  driver: string | null,
  broker: string | null,
): Promise<string> {
  const rows = await query<{ id: string }>(
    `INSERT INTO loads (organization_id, load_number, status, total_rate_cents, driver_id, broker_id, idempotency_key)
     VALUES ($1, $2, $3, 260000, $4, $5, $6) RETURNING id`,
    [orgId, loadNumber, status, driver, broker, randomUUID()],
  );
  return rows[0].id;
}

/** A fresh delivered load with its discrepancies opened, ready for generation. */
async function makeLoad(loadNumber: string): Promise<string> {
  const loadId = await insertLoad(org.organization_id, loadNumber, 'delivered', driverId, brokerId);
  await postApi(org.access_token, `/v1/loads/${loadId}/discrepancies/refresh`);
  return loadId;
}

async function generate(loadId: string): Promise<{
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  created: Record<string, any>[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  existing: Record<string, any>[];
}> {
  const res = await postApi(org.access_token, '/v1/collection-tasks/generate', { load_id: loadId });
  expect(res.status).toBe(200);
  return res.body.data as {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
    created: Record<string, any>[];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
    existing: Record<string, any>[];
  };
}

async function listTasks(loadId: string): Promise<Record<string, unknown>[]> {
  const res = await getApi(org.access_token, `/v1/collection-tasks?load_id=${loadId}`);
  expect(res.status).toBe(200);
  return res.body.data as Record<string, unknown>[];
}

async function matchPod(loadId: string, loadNumber: string): Promise<void> {
  const text = fixtureText('pod-1').replace('RC-12345', loadNumber);
  const up = await request(app)
    .post('/v1/documents/upload')
    .set('Authorization', `Bearer ${org.access_token}`)
    .attach('file', Buffer.from(text, 'utf8'), 'pod-1.txt');
  expect(up.status).toBe(201);
  const docId = up.body.data.id as string;
  await postApi(org.access_token, `/v1/documents/${docId}/classify`);
  await postApi(org.access_token, `/v1/documents/${docId}/extract`);
  const matched = await postApi(org.access_token, `/v1/documents/${docId}/match`);
  expect(matched.status).toBe(200);
  expect(matched.body.data.match).not.toBeNull();
  expect(matched.body.data.match.load_id).toBe(loadId);
}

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

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
async function getApi(token: string, url: string): Promise<ApiResponse> {
  const res = await request(app).get(url).set('Authorization', `Bearer ${token}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
async function patchApi(
  token: string,
  url: string,
  body: Record<string, unknown>,
): Promise<ApiResponse> {
  const res = await request(app).patch(url).set('Authorization', `Bearer ${token}`).send(body);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

beforeAll(async () => {
  storageDir = await mkdtemp(path.join(tmpdir(), 'truckingops-storage-'));
  process.env.STORAGE_LOCAL_DIR = storageDir;
  org = await registerOrg('coll');
  const drivers = await query<{ id: string }>(
    `INSERT INTO drivers (organization_id, first_name, last_name) VALUES ($1, 'Sam', 'Reyes') RETURNING id`,
    [org.organization_id],
  );
  driverId = drivers[0].id;
  const brokers = await query<{ id: string }>(
    `INSERT INTO brokers (organization_id, name) VALUES ($1, 'Meridian Freight LLC') RETURNING id`,
    [org.organization_id],
  );
  brokerId = brokers[0].id;
});

afterAll(async () => {
  await closeTestResources();
  if (storageDir) await rm(storageDir, { recursive: true, force: true });
});

describe('document collection (API)', () => {
  it('generates one task per missing required document, assigned to the right party', async () => {
    const loadId = await makeLoad('RC-10001');
    const { created, existing } = await generate(loadId);
    // Delivered: rate_confirmation, bol, pod required; invoice is not.
    expect(created).toHaveLength(3);
    expect(existing).toHaveLength(0);
    const byType = Object.fromEntries(created.map((t) => [t.document_type, t]));
    expect(byType.pod.assignee_type).toBe('driver');
    expect(byType.pod.assignee_id).toBe(driverId);
    expect(byType.pod.assignee_label).toBe('Sam Reyes');
    expect(byType.pod.message_draft).toContain('RC-10001');
    expect(byType.pod.message_draft).toContain('proof of delivery');
    expect(byType.pod.message_status).toBe('draft');
    expect(byType.bol.assignee_type).toBe('driver');
    expect(byType.rate_confirmation.assignee_type).toBe('broker');
    expect(byType.rate_confirmation.assignee_id).toBe(brokerId);
    expect(byType.rate_confirmation.message_draft).toContain('rate confirmation');
    // POD task links the missing_pod discrepancy.
    expect(byType.pod.discrepancy_id).not.toBeNull();
    // Due in about 48 hours.
    const due = new Date(byType.pod.due_at as string).getTime();
    expect(due - Date.now()).toBeGreaterThan(47 * 60 * 60 * 1000);
    expect(due - Date.now()).toBeLessThan(49 * 60 * 60 * 1000);
  });

  it('re-generating does not duplicate open tasks', async () => {
    const loadId = await makeLoad('RC-10002');
    const first = await generate(loadId);
    expect(first.created).toHaveLength(3);
    const second = await generate(loadId);
    expect(second.created).toHaveLength(0);
    expect(second.existing).toHaveLength(3);
  });

  it('a load with no driver or broker assigns tasks to the office', async () => {
    const loadId = await insertLoad(org.organization_id, 'RC-10003', 'delivered', null, null);
    await postApi(org.access_token, `/v1/loads/${loadId}/discrepancies/refresh`);
    const { created } = await generate(loadId);
    const pod = created.find((t) => t.document_type === 'pod');
    expect(pod?.assignee_type).toBe('office');
    expect(pod?.assignee_id).toBeNull();
    expect(pod?.message_draft).toContain('No driver is assigned');
  });

  it('approves a message draft, and refuses to approve it twice', async () => {
    const loadId = await makeLoad('RC-10004');
    await generate(loadId);
    const tasks = await listTasks(loadId);
    const pod = tasks.find((t) => t.document_type === 'pod') as Record<string, unknown>;
    const approved = await postApi(
      org.access_token,
      `/v1/collection-tasks/${pod.id}/message/approve`,
    );
    expect(approved.status).toBe(200);
    expect(approved.body.data.message_status).toBe('approved');
    // The message is still just a draft text: nothing was sent.
    expect(approved.body.data.message_draft).toContain('proof of delivery');
    const again = await postApi(org.access_token, `/v1/collection-tasks/${pod.id}/message/approve`);
    expect(again.status).toBe(409);
  });

  it('moves a task through its statuses, and rejects illegal jumps', async () => {
    const loadId = await makeLoad('RC-10005');
    await generate(loadId);
    const tasks = await listTasks(loadId);
    const bol = tasks.find((t) => t.document_type === 'bol') as Record<string, unknown>;
    const illegal = await patchApi(org.access_token, `/v1/collection-tasks/${bol.id}`, {
      status: 'completed',
    });
    expect(illegal.status).toBe(409);
    const started = await patchApi(org.access_token, `/v1/collection-tasks/${bol.id}`, {
      status: 'in_progress',
    });
    expect(started.status).toBe(200);
    expect(started.body.data.status).toBe('in_progress');
    const waiting = await patchApi(org.access_token, `/v1/collection-tasks/${bol.id}`, {
      status: 'waiting',
    });
    expect(waiting.body.data.status).toBe('waiting');
  });

  it('matching a POD completes its task and resolves the linked discrepancy', async () => {
    const loadId = await makeLoad('RC-10006');
    await generate(loadId);
    await matchPod(loadId, 'RC-10006');
    const tasks = await listTasks(loadId);
    const pod = tasks.find((t) => t.document_type === 'pod') as Record<string, unknown>;
    expect(pod.status).toBe('completed');
    expect(pod.completed_at).not.toBeNull();
    const discrepancies = await getApi(
      org.access_token,
      `/v1/discrepancies?load_id=${loadId}&status=open`,
    );
    expect(
      discrepancies.body.data.some(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test data shape
        (d: any) => d.type === 'missing_pod',
      ),
    ).toBe(false);
  });

  it('the collection summary reports tasks and counts', async () => {
    const loadId = await makeLoad('RC-10007');
    await generate(loadId);
    const before = await getApi(org.access_token, `/v1/loads/${loadId}/collection`);
    expect(before.body.data.counts).toEqual({ total: 3, open: 3, completed: 0 });
    await matchPod(loadId, 'RC-10007');
    const after = await getApi(org.access_token, `/v1/loads/${loadId}/collection`);
    expect(after.body.data.counts).toEqual({ total: 3, open: 2, completed: 1 });
    const podItem = after.body.data.items.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test data shape
      (i: any) => i.type === 'pod',
    );
    expect(podItem.satisfied).toBe(true);
  });

  it('generating tasks for a missing load is a 404; cross-tenant is a 404', async () => {
    const missing = await postApi(org.access_token, '/v1/collection-tasks/generate', {
      load_id: randomUUID(),
    });
    expect(missing.status).toBe(404);
    const loadId = await makeLoad('RC-10008');
    const { created } = await generate(loadId);
    const other = await registerOrg('coll2');
    const cross = await postApi(other.access_token, '/v1/collection-tasks/generate', {
      load_id: loadId,
    });
    expect(cross.status).toBe(404);
    const crossTask = await getApi(other.access_token, `/v1/collection-tasks/${created[0].id}`);
    expect(crossTask.status).toBe(404);
  });

  it('the pipeline job auto-completes the BOL task when the BOL matches', async () => {
    const loadId = await makeLoad('RC-10009');
    await generate(loadId);
    const text = fixtureText('bol-1').replace('RC-12345', 'RC-10009');
    const up = await request(app)
      .post('/v1/documents/upload')
      .set('Authorization', `Bearer ${org.access_token}`)
      .attach('file', Buffer.from(text, 'utf8'), 'bol-1.txt');
    expect(up.status).toBe(201);
    const docId = up.body.data.id as string;
    const { processDocument } = await import('../src/services/documentPipeline');
    const result = await processDocument(org.organization_id, docId);
    expect(result.match).not.toBeNull();
    expect(result.match!.load_id).toBe(loadId);
    const tasks = await listTasks(loadId);
    const bol = tasks.find((t) => t.document_type === 'bol') as Record<string, unknown>;
    expect(bol.status).toBe('completed');
  });
});

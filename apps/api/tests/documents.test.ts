import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { query } from '../src/db';
import { LocalStorageBackend } from '../src/services/storageService';
import { EICAR_TEST_STRING } from '../src/services/malwareScanService';

/**
 * Document infrastructure tests (v0.5.0).
 *
 * The stub scanner is used (MALWARE_SCANNER=stub): it returns clean for
 * ordinary fixtures and infected only for the EICAR test string, so the
 * quarantine flow is exercised without a real scanner. One test switches
 * the scanner to 'none' to prove the secure default — pending scans
 * block preview and processing.
 */

process.env.MALWARE_SCANNER = 'stub';
let storageDir = '';

const fixturesDir = path.resolve(process.cwd(), '../../tests/fixtures');
const rcPdf = readFileSync(path.join(fixturesDir, 'rc-1.pdf'));

async function loginAs(org: TestOrg, role: string): Promise<string> {
  const email = uniqueEmail(role.toLowerCase().replace(/[^a-z]/g, ''));
  const created = await request(app)
    .post('/v1/users')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({
      email,
      password: 'correct-horse-battery-staple-1',
      first_name: role,
      last_name: 'User',
      role,
    });
  expect(created.status).toBe(201);
  const login = await request(app)
    .post('/v1/auth/login')
    .send({ email, password: 'correct-horse-battery-staple-1' });
  return login.body.tokens.access_token as string;
}

async function upload(
  token: string,
  filename: string,
  buffer: Buffer,
  fields: Record<string, string> = {},
  contentType?: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
): Promise<{ status: number; body: Record<string, any> }> {
  const req = request(app).post('/v1/documents/upload').set('Authorization', `Bearer ${token}`);
  for (const [k, v] of Object.entries(fields)) req.field(k, v);
  if (contentType) req.attach('file', buffer, { filename, contentType });
  else req.attach('file', buffer, filename);
  const res = await req;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supertest response shape
  return { status: res.status, body: res.body as Record<string, any> };
}

describe('document infrastructure', () => {
  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(tmpdir(), 'truckingops-docs-'));
    process.env.STORAGE_LOCAL_DIR = storageDir;
  });

  afterAll(async () => {
    await closeTestResources();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('uploads a text file, stores it, and previews the exact bytes', async () => {
    const org = await registerOrg('docs-text');
    const body = Buffer.from('Bill of lading\nLoad 77881\n', 'utf8');
    const { status, body: res } = await upload(org.access_token, 'bol-1.txt', body);
    expect(status).toBe(201);
    expect(res.data.malware_scan_status).toBe('clean');
    expect(res.data.duplicate).toBe(false);
    expect(res.data.current_version).toBe(1);
    expect(res.data.type).toBe('other');

    const preview = await request(app)
      .get(`/v1/documents/${res.data.id}/preview`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(preview.status).toBe(200);
    expect(preview.headers['content-disposition']).toMatch(/inline/);
    expect(preview.text).toBe('Bill of lading\nLoad 77881\n');

    const download = await request(app)
      .get(`/v1/documents/${res.data.id}/download`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(download.status).toBe(200);
    expect(download.headers['content-disposition']).toMatch(/attachment/);
  });

  it('uploads a real PDF and records its SHA-256', async () => {
    const org = await registerOrg('docs-pdf');
    const { status, body } = await upload(org.access_token, 'RC-12345.pdf', rcPdf, {
      type: 'rate_confirmation',
    });
    expect(status).toBe(201);
    expect(body.data.type).toBe('rate_confirmation');
    expect(body.data.mime_type).toBe('application/pdf');
    expect(body.data.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(body.data.size_bytes).toBe(rcPdf.length);
  });

  it('a duplicate upload returns the existing document instead of a second copy', async () => {
    const org = await registerOrg('docs-dup');
    const first = await upload(org.access_token, 'a.txt', Buffer.from('same bytes'));
    expect(first.status).toBe(201);
    const second = await upload(org.access_token, 'renamed.txt', Buffer.from('same bytes'));
    expect(second.status).toBe(200);
    expect(second.body.data.duplicate).toBe(true);
    expect(second.body.data.id).toBe(first.body.data.id);
    const list = await request(app)
      .get('/v1/documents')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.body.data).toHaveLength(1);
  });

  it('the same file in another organization is a separate document', async () => {
    const orgA = await registerOrg('docs-dup-a');
    const orgB = await registerOrg('docs-dup-b');
    const a = await upload(orgA.access_token, 'a.txt', Buffer.from('shared bytes'));
    const b = await upload(orgB.access_token, 'a.txt', Buffer.from('shared bytes'));
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body.data.duplicate).toBe(false);
    expect(b.body.data.id).not.toBe(a.body.data.id);
  });

  it('rejects unsupported types, magic-byte mismatches, and oversized files', async () => {
    const org = await registerOrg('docs-reject');
    const zip = await upload(
      org.access_token,
      'x.zip',
      Buffer.from('PK\x03\x04fake'),
      {},
      'application/zip',
    );
    expect(zip.status).toBe(400);
    const mismatch = await upload(
      org.access_token,
      'fake.png',
      Buffer.from('%PDF-1.4 not a png'),
      {},
      'image/png',
    );
    expect(mismatch.status).toBe(400);
    const empty = await upload(org.access_token, 'empty.txt', Buffer.from(''));
    expect(empty.status).toBe(400);
    const big = await upload(
      org.access_token,
      'big.pdf',
      Buffer.alloc(10 * 1024 * 1024 + 1, 0x25),
      {},
      'application/pdf',
    );
    expect(big.status).toBe(400);
  });

  it('quarantines an infected upload and blocks its preview', async () => {
    const org = await registerOrg('docs-eicar');
    const { status, body } = await upload(
      org.access_token,
      'eicar.txt',
      Buffer.from(`test file\n${EICAR_TEST_STRING}\n`, 'utf8'),
    );
    expect(status).toBe(422);
    expect(body.data.quarantined).toBe(true);
    expect(body.data.malware_scan_status).toBe('infected');
    const preview = await request(app)
      .get(`/v1/documents/${body.data.id}/preview`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(preview.status).toBe(409);
  });

  it('with no scanner configured the upload stays pending and preview is blocked', async () => {
    const org = await registerOrg('docs-noscan');
    process.env.MALWARE_SCANNER = 'none';
    try {
      const { status, body } = await upload(
        org.access_token,
        'pending.txt',
        Buffer.from('unscanned'),
      );
      expect(status).toBe(201);
      expect(body.data.malware_scan_status).toBe('pending');
      const preview = await request(app)
        .get(`/v1/documents/${body.data.id}/preview`)
        .set('Authorization', `Bearer ${org.access_token}`);
      expect(preview.status).toBe(409);
    } finally {
      process.env.MALWARE_SCANNER = 'stub';
    }
  });

  it('lists and filters documents, and searches by filename', async () => {
    const org = await registerOrg('docs-list');
    await upload(org.access_token, 'bol-9.txt', Buffer.from('bol'), { type: 'bol' });
    await upload(org.access_token, 'pod-9.txt', Buffer.from('pod'), { type: 'pod' });
    await upload(org.access_token, 'invoice-9.txt', Buffer.from('inv'), { type: 'invoice' });
    const all = await request(app)
      .get('/v1/documents')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(all.body.data).toHaveLength(3);
    expect(all.body.pagination.total).toBe(3);
    const bols = await request(app)
      .get('/v1/documents?type=bol')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(bols.body.data).toHaveLength(1);
    expect(bols.body.data[0].type).toBe('bol');
    const search = await request(app)
      .get('/v1/documents?search=invoice')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(search.body.data).toHaveLength(1);
    expect(search.body.data[0].original_filename).toBe('invoice-9.txt');
  });

  it('a revised upload becomes version 2 and history lists both versions', async () => {
    const org = await registerOrg('docs-version');
    const first = await upload(org.access_token, 'bol.txt', Buffer.from('version one'));
    expect(first.status).toBe(201);
    const id = first.body.data.id as string;
    const req = request(app)
      .post(`/v1/documents/${id}/versions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .field('supersede_reason', 'Corrected weight')
      .attach('file', Buffer.from('version two'), 'bol.txt');
    const second = await req;
    expect(second.status).toBe(201);
    expect(second.body.data.current_version).toBe(2);
    const versions = await request(app)
      .get(`/v1/documents/${id}/versions`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(versions.status).toBe(200);
    expect(versions.body.data).toHaveLength(2);
    expect(versions.body.data[0].version).toBe(2);
    expect(versions.body.data[1].version).toBe(1);
    expect(versions.body.data[0].supersede_reason).toBe('Corrected weight');
    const preview = await request(app)
      .get(`/v1/documents/${id}/preview`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(preview.text).toBe('version two');
  });

  it('cross-tenant documents are 404 and a Dispatcher cannot delete', async () => {
    const orgA = await registerOrg('docs-tenant-a');
    const orgB = await registerOrg('docs-tenant-b');
    const doc = await upload(orgA.access_token, 'secret.txt', Buffer.from('secret'));
    const other = await request(app)
      .get(`/v1/documents/${doc.body.data.id}`)
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(other.status).toBe(404);
    const otherPreview = await request(app)
      .get(`/v1/documents/${doc.body.data.id}/preview`)
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(otherPreview.status).toBe(404);

    const dispatcher = await loginAs(orgA, 'Dispatcher');
    const denied = await request(app)
      .delete(`/v1/documents/${doc.body.data.id}`)
      .set('Authorization', `Bearer ${dispatcher}`);
    expect(denied.status).toBe(403);
    // A Dispatcher may upload, though.
    const up = await upload(dispatcher, 'dispatcher.txt', Buffer.from('ok'));
    expect(up.status).toBe(201);
  });

  it('soft delete hides the document and purge removes its stored files', async () => {
    const org = await registerOrg('docs-delete');
    const doc = await upload(org.access_token, 'todelete.txt', Buffer.from('bye'));
    const id = doc.body.data.id as string;
    const deleted = await request(app)
      .delete(`/v1/documents/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(deleted.status).toBe(200);
    const gone = await request(app)
      .get(`/v1/documents/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(gone.status).toBe(404);
    const list = await request(app)
      .get('/v1/documents')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.body.data).toHaveLength(0);

    const doc2 = await upload(org.access_token, 'topurge.txt', Buffer.from('purge me'));
    const id2 = doc2.body.data.id as string;
    const storage = new LocalStorageBackend(storageDir);
    const rows = await query<{ storage_key: string }>(
      `SELECT storage_key FROM documents WHERE id = $1`,
      [id2],
    );
    expect(await storage.exists(rows[0].storage_key)).toBe(true);
    const purged = await request(app)
      .post(`/v1/documents/${id2}/purge`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(purged.status).toBe(200);
    expect(await storage.exists(rows[0].storage_key)).toBe(false);
    const remaining = await query(`SELECT id FROM documents WHERE id = $1`, [id2]);
    expect(remaining).toHaveLength(0);
  });

  it('retention policies expire old documents on apply', async () => {
    const org = await registerOrg('docs-retention');
    const policy = await request(app)
      .post('/v1/documents/retention-policies')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ document_type: 'all', retention_days: 1, action: 'soft_delete' });
    expect(policy.status).toBe(201);
    expect(policy.body.data.document_type).toBe('all');

    const doc = await upload(org.access_token, 'old.txt', Buffer.from('old'));
    const id = doc.body.data.id as string;
    await query(
      `UPDATE documents SET created_at = now() - interval '2 days',
         retain_until = now() - interval '1 day' WHERE id = $1`,
      [id],
    );
    const applied = await request(app)
      .post('/v1/documents/retention/apply')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(applied.status).toBe(200);
    expect(applied.body.data.soft_deleted).toContain(id);
    const gone = await request(app)
      .get(`/v1/documents/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(gone.status).toBe(404);

    // A fresh document is untouched by the same policy.
    const fresh = await upload(org.access_token, 'fresh.txt', Buffer.from('fresh'));
    const applied2 = await request(app)
      .post('/v1/documents/retention/apply')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(applied2.body.data.soft_deleted).not.toContain(fresh.body.data.id);

    const bad = await request(app)
      .post('/v1/documents/retention-policies')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ document_type: 'nonsense', retention_days: 1, action: 'soft_delete' });
    expect(bad.status).toBe(400);
  });
});

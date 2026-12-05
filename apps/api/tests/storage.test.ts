import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalStorageBackend, S3StorageBackend } from '../src/services/storageService';

/**
 * Storage backend tests (v0.5.0). The S3 backend is exercised against an
 * in-process stub S3 server — no live bucket exists on this VM — which
 * records the SigV4 Authorization header the AWS SDK sends, so the test
 * proves the client actually signs and addresses objects correctly.
 */

const objects = new Map<string, { body: Buffer; contentType: string }>();
let sawAuthHeader = '';
let server: Server;
let port = 0;

function stubS3(req: IncomingMessage, res: ServerResponse): void {
  sawAuthHeader = String(req.headers.authorization ?? '');
  const key = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/test-bucket\//, '');
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    if (req.method === 'PUT') {
      objects.set(key, {
        body: Buffer.concat(chunks),
        contentType: String(req.headers['content-type'] ?? ''),
      });
      res.writeHead(200, { ETag: '"stub-etag"' });
      res.end();
      return;
    }
    if (req.method === 'GET') {
      const obj = objects.get(key);
      if (!obj) {
        res.writeHead(404, { 'Content-Type': 'application/xml' });
        res.end('<Error><Code>NoSuchKey</Code></Error>');
        return;
      }
      res.writeHead(200, { 'Content-Type': obj.contentType });
      res.end(obj.body);
      return;
    }
    if (req.method === 'HEAD') {
      if (!objects.has(key)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Length': String(objects.get(key)!.body.length) });
      res.end();
      return;
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(405);
    res.end();
  });
}

describe('storage backends', () => {
  let localDir = '';

  beforeAll(async () => {
    localDir = await mkdtemp(path.join(tmpdir(), 'truckingops-storage-'));
    server = createServer(stubS3);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        port = (server.address() as { port: number }).port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(localDir, { recursive: true, force: true });
  });

  it('local backend round-trips bytes and rejects unsafe keys', async () => {
    const backend = new LocalStorageBackend(localDir);
    await backend.put('org/o1/documents/d1/v1/a.txt', Buffer.from('hello'), 'text/plain');
    expect(await backend.exists('org/o1/documents/d1/v1/a.txt')).toBe(true);
    expect((await backend.get('org/o1/documents/d1/v1/a.txt')).toString()).toBe('hello');
    await backend.delete('org/o1/documents/d1/v1/a.txt');
    expect(await backend.exists('org/o1/documents/d1/v1/a.txt')).toBe(false);
    await expect(backend.put('../escape.txt', Buffer.from('x'), 'text/plain')).rejects.toThrow();
    await expect(backend.put('/absolute.txt', Buffer.from('x'), 'text/plain')).rejects.toThrow();
  });

  it('S3 backend signs requests and round-trips objects via the stub server', async () => {
    const backend = new S3StorageBackend({
      endpoint: `http://127.0.0.1:${port}`,
      bucket: 'test-bucket',
      region: 'us-east-1',
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
    });
    const key = 'org/o1/documents/d1/v1/bol.pdf';
    await backend.put(key, Buffer.from('%PDF-1.4 fake'), 'application/pdf');
    expect(sawAuthHeader).toMatch(/^AWS4-HMAC-SHA256 /);
    expect(await backend.exists(key)).toBe(true);
    expect((await backend.get(key)).toString()).toBe('%PDF-1.4 fake');
    await backend.delete(key);
    expect(await backend.exists(key)).toBe(false);
    await expect(backend.get(key)).rejects.toMatchObject({ status: 404 });
  });

  it('S3 backend refuses to construct without an endpoint or bucket', () => {
    expect(
      () =>
        new S3StorageBackend({
          endpoint: '',
          bucket: '',
          region: 'us-east-1',
          accessKeyId: 'x',
          secretAccessKey: 'y',
        }),
    ).toThrow(/not configured/);
  });
});

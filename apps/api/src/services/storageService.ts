import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { config } from '../config';
import { ApiError, internalError } from '../errors';
import { logger } from '../logger';

/**
 * Document storage (v0.5.0).
 *
 * Two backends behind one interface. `local` writes files under
 * STORAGE_LOCAL_DIR (default `<repo>/.storage`, gitignored) and is what
 * development and tests use — MinIO is not provisioned on this VM.
 * `s3` talks to any S3-compatible endpoint (MinIO, AWS S3) with the
 * AWS SDK v3; it is tested against an in-process stub S3 server, not a
 * live bucket (see tests/storage.test.ts). The bucket must exist before
 * use; this service never creates it.
 *
 * Storage keys are namespaced per organization and document so one
 * tenant can never address another tenant's object by key: every
 * database lookup is org-scoped first, and keys embed the org id.
 */

export interface StorageBackend {
  put(key: string, buffer: Buffer, mimeType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export interface S3StorageOptions {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

function assertSafeKey(key: string): void {
  if (!key || key.startsWith('/') || key.includes('..') || key.includes('\\')) {
    throw internalError(`Refusing unsafe storage key: ${key}`);
  }
}

function storageError(err: unknown, operation: string, key: string): ApiError {
  const name = (err as { name?: string })?.name ?? '';
  const message = (err as Error)?.message ?? String(err);
  if (name === 'NoSuchKey' || name === 'NotFound') {
    return new ApiError('NOT_FOUND', 404, `Stored object not found: ${key}`);
  }
  logger.error({ err, operation, key }, 'Storage operation failed');
  return new ApiError('INTEGRATION_ERROR', 503, `Storage ${operation} failed: ${message}`);
}

/** Local-disk backend. The root is created on first use. */
export class LocalStorageBackend implements StorageBackend {
  readonly root: string;

  constructor(root?: string) {
    this.root =
      root ?? process.env.STORAGE_LOCAL_DIR ?? path.resolve(__dirname, '../../..', '.storage');
  }

  private resolve(key: string): string {
    assertSafeKey(key);
    return path.join(this.root, ...key.split('/'));
  }

  async put(key: string, buffer: Buffer, _mimeType: string): Promise<void> {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, buffer);
  }

  async get(key: string): Promise<Buffer> {
    try {
      return await readFile(this.resolve(key));
    } catch (err) {
      throw storageError(err, 'get', key);
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await rm(this.resolve(key), { force: true });
    } catch (err) {
      throw storageError(err, 'delete', key);
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.resolve(key));
      return true;
    } catch {
      return false;
    }
  }
}

/** S3-compatible backend (AWS SDK v3, path-style for MinIO). */
export class S3StorageBackend implements StorageBackend {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(options: S3StorageOptions) {
    if (!options.endpoint || !options.bucket) {
      throw new ApiError(
        'INTEGRATION_ERROR',
        503,
        'S3 storage is not configured (S3_ENDPOINT / S3_BUCKET missing)',
      );
    }
    this.bucket = options.bucket;
    this.client = new S3Client({
      endpoint: options.endpoint,
      region: options.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
    });
  }

  async put(key: string, buffer: Buffer, mimeType: string): Promise<void> {
    assertSafeKey(key);
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: buffer,
          ContentType: mimeType,
        }),
      );
    } catch (err) {
      throw storageError(err, 'put', key);
    }
  }

  async get(key: string): Promise<Buffer> {
    assertSafeKey(key);
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!res.Body) throw new ApiError('NOT_FOUND', 404, `Stored object not found: ${key}`);
      const chunks: Buffer[] = [];
      for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw storageError(err, 'get', key);
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (err) {
      throw storageError(err, 'delete', key);
    }
  }

  async exists(key: string): Promise<boolean> {
    assertSafeKey(key);
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (err) {
      const name = (err as { name?: string })?.name ?? '';
      if (name === 'NotFound' || name === 'NoSuchKey') return false;
      throw storageError(err, 'head', key);
    }
  }
}

export function getStorageBackend(): StorageBackend {
  if (config.STORAGE_BACKEND === 's3') {
    return new S3StorageBackend({
      endpoint: config.S3_ENDPOINT ?? '',
      bucket: config.S3_BUCKET ?? '',
      region: config.S3_REGION,
      accessKeyId: config.S3_ACCESS_KEY ?? '',
      secretAccessKey: config.S3_SECRET_KEY ?? '',
    });
  }
  return new LocalStorageBackend();
}

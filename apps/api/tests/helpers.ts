import { createHash } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app';
import { closePool, query, queryOne } from '../src/db';
import { closeRedis } from '../src/redis';
import { closeQueue } from '../src/services/queue';

export const app = createApp();

let counter = 0;
export function uniqueEmail(prefix = 'test'): string {
  counter += 1;
  return `${prefix}+${Date.now()}-${counter}@example.test`;
}

export interface TestOrg {
  organization_id: string;
  user_id: string;
  email: string;
  access_token: string;
  refresh_token: string;
}

/** Register a fresh organization and return its owner tokens. */
export async function registerOrg(prefix = 'test'): Promise<TestOrg> {
  const email = uniqueEmail(prefix);
  const res = await request(app)
    .post('/v1/auth/register')
    .send({
      organization_name: `Test Carrier ${prefix}`,
      email,
      password: 'correct-horse-battery-staple-1',
      first_name: 'Test',
      last_name: 'Owner',
    });
  if (res.status !== 201)
    throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    organization_id: res.body.user.organization_id,
    user_id: res.body.user.id,
    email,
    access_token: res.body.tokens.access_token,
    refresh_token: res.body.tokens.refresh_token,
  };
}

export async function closeTestResources(): Promise<void> {
  // Each test file gets a fresh module registry, so these may already be
  // closed; never let teardown hide a test failure.
  await closeQueue().catch(() => undefined);
  await closePool().catch(() => undefined);
  await closeRedis().catch(() => undefined);
}

/**
 * Insert an email message with one attachment directly (the same rows the
 * sync writes), for pipeline/battery tests that need a custom message.
 * Returns the email message id.
 */
export async function insertMessageWithAttachment(
  orgId: string,
  providerMessageId: string,
  subject: string,
  bodyText: string,
  filename: string,
  mimeType: string,
  content: Buffer,
): Promise<string> {
  const hash = createHash('sha256')
    .update(['dispatch@acme-broker.example', subject, bodyText].join('\n'))
    .digest('hex');
  const message = await queryOne<{ id: string }>(
    `INSERT INTO email_messages
       (organization_id, provider, provider_message_id, from_address, subject, body_text,
        received_at, classification, classification_confidence, content_hash, status)
     VALUES ($1, 'gmail', $2, 'dispatch@acme-broker.example', $3, $4, now(),
       'rate_confirmation', 0.95, $5, 'new') RETURNING id`,
    [orgId, providerMessageId, subject, bodyText, hash],
  );
  const sha256 = createHash('sha256').update(content).digest('hex');
  const doc = await queryOne<{ id: string }>(
    `INSERT INTO documents
       (organization_id, type, original_filename, storage_key, mime_type, size_bytes,
        sha256, source, source_message_id, malware_scan_status)
     VALUES ($1, 'other', $2, $3, $4, $5, $6, 'email', $7, 'pending') RETURNING id`,
    [
      orgId,
      filename,
      `email/${providerMessageId}/${filename}`,
      mimeType,
      content.length,
      sha256,
      providerMessageId,
    ],
  );
  await query(
    `INSERT INTO email_attachments
       (organization_id, email_message_id, document_id, filename, mime_type, size_bytes, sha256, content)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [orgId, message!.id, doc!.id, filename, mimeType, content.length, sha256, content],
  );
  return message!.id;
}

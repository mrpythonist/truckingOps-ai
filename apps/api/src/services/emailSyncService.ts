import { createHash } from 'node:crypto';
import { query, queryOne, withTransaction } from '../db';
import { ApiError } from '../errors';
import { logger } from '../logger';
import { audit } from './auditService';
import { decryptSecret, encryptSecret } from './cryptoService';
import {
  GmailProvider,
  MockEmailProvider,
  OutlookProvider,
  contentHash,
  type EmailProvider,
  type ProviderMessage,
} from './emailProviders';

/**
 * Email classification and synchronization (v0.4.0).
 *
 * Classification is a deterministic rules classifier over subject + body:
 * it labels mail so the load-intake agent knows what to process, and it
 * never claims LLM understanding. Duplicate detection uses the provider
 * message id first and a SHA-256 content hash second, so a broker
 * re-sending the same confirmation under a new id is still caught.
 * Attachments are stored in `email_attachments` (interim local storage)
 * and linked to a `documents` row with source 'email'; Phase 4 moves file
 * bytes to object storage.
 */

export type EmailClassification =
  'load_related' | 'rate_confirmation' | 'bol' | 'pod' | 'invoice' | 'other' | 'unclassified';

export interface Classification {
  classification: EmailClassification;
  confidence: number;
}

const LOAD_KEYWORDS = [
  'load number',
  'pickup',
  'delivery',
  'dispatch',
  'broker',
  'rate',
  'truck',
  'trailer',
  'detention',
  'lumper',
];

export function classifyEmail(subject: string, body: string): Classification {
  const text = `${subject}\n${body}`.toLowerCase();
  if (text.includes('rate confirmation') || text.includes('rate con')) {
    return { classification: 'rate_confirmation', confidence: 0.95 };
  }
  if (text.includes('bill of lading') || /\bbol\b/.test(text)) {
    return { classification: 'bol', confidence: 0.9 };
  }
  if (text.includes('proof of delivery') || /\bpod\b/.test(text)) {
    return { classification: 'pod', confidence: 0.9 };
  }
  if (text.includes('invoice')) {
    return { classification: 'invoice', confidence: 0.85 };
  }
  const hits = LOAD_KEYWORDS.filter((k) => text.includes(k)).length;
  if (hits >= 2) return { classification: 'load_related', confidence: 0.7 };
  if (hits === 1) return { classification: 'load_related', confidence: 0.55 };
  return { classification: 'other', confidence: 0.8 };
}

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export interface IntegrationRow {
  id: string;
  organization_id: string;
  provider: 'gmail' | 'outlook';
  status: string;
  configuration: Record<string, unknown> | null;
  last_sync_at: string | null;
  last_error: string | null;
}

export function providerFor(integration: IntegrationRow): EmailProvider {
  const mode = (integration.configuration as { mode?: string } | null)?.mode;
  if (mode === 'mock') return new MockEmailProvider();
  return integration.provider === 'outlook' ? new OutlookProvider() : new GmailProvider();
}

interface CredentialRow {
  id: string;
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  token_expires_at: string | null;
}

/** Load the integration and a usable access token (refreshing when expired). */
export async function accessTokenFor(
  integration: IntegrationRow,
): Promise<{ accessToken: string; provider: EmailProvider }> {
  const provider = providerFor(integration);
  if ((integration.configuration as { mode?: string } | null)?.mode === 'mock') {
    return { accessToken: 'mock', provider };
  }
  const creds = await queryOne<CredentialRow>(
    `SELECT id, access_token_encrypted, refresh_token_encrypted, token_expires_at
     FROM integration_credentials WHERE integration_id = $1`,
    [integration.id],
  );
  if (!creds?.access_token_encrypted) {
    throw new ApiError(
      'INTEGRATION_ERROR',
      409,
      `No ${integration.provider} credentials stored for this organization. Connect the account first.`,
    );
  }
  let accessToken = decryptSecret(creds.access_token_encrypted);
  const expired =
    creds.token_expires_at && new Date(creds.token_expires_at).getTime() <= Date.now();
  if (expired && creds.refresh_token_encrypted) {
    const refreshed = await provider.refreshAccessToken(
      decryptSecret(creds.refresh_token_encrypted),
    );
    accessToken = refreshed.access_token;
    const expiresAt = refreshed.expires_in
      ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString()
      : null;
    await query(
      `UPDATE integration_credentials
       SET access_token_encrypted = $1, refresh_token_encrypted = $2, token_expires_at = $3, updated_at = now()
       WHERE id = $4`,
      [
        encryptSecret(refreshed.access_token),
        refreshed.refresh_token
          ? encryptSecret(refreshed.refresh_token)
          : creds.refresh_token_encrypted,
        expiresAt,
        creds.id,
      ],
    );
  }
  return { accessToken, provider };
}

export interface SyncResult {
  sync_run_id: string;
  messages_fetched: number;
  messages_new: number;
  duplicates_skipped: number;
  status: string;
  error?: string;
}

async function storeMessage(
  orgId: string,
  integration: IntegrationRow,
  message: ProviderMessage,
): Promise<{ created: boolean; duplicateOfId?: string }> {
  const hash = contentHash(message.from_address, message.subject, message.body_text);
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM email_messages
     WHERE organization_id = $1 AND (provider_message_id = $2 OR content_hash = $3)
     ORDER BY created_at ASC LIMIT 1`,
    [orgId, message.provider_message_id, hash],
  );
  const classification = classifyEmail(message.subject, message.body_text);
  if (existing) {
    // Record the duplicate attempt as a row pointing at the original, so
    // the operator can see the broker re-sent it, without re-processing.
    await query(
      `INSERT INTO email_messages
         (organization_id, integration_id, provider, provider_message_id, thread_id,
          from_address, to_addresses, subject, snippet, body_text, received_at,
          classification, classification_confidence, content_hash, status, duplicate_of_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'duplicate',$15)
       ON CONFLICT (organization_id, provider, provider_message_id) DO NOTHING`,
      [
        orgId,
        integration.id,
        integration.provider,
        message.provider_message_id,
        message.thread_id,
        message.from_address,
        message.to_addresses,
        message.subject,
        message.snippet,
        message.body_text,
        message.received_at,
        classification.classification,
        classification.confidence,
        hash,
        existing.id,
      ],
    );
    return { created: false, duplicateOfId: existing.id };
  }
  const created = await withTransaction(async (client) => {
    const inserted = await client.query(
      `INSERT INTO email_messages
         (organization_id, integration_id, provider, provider_message_id, thread_id,
          from_address, to_addresses, subject, snippet, body_text, received_at,
          classification, classification_confidence, content_hash, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'new')
       RETURNING id`,
      [
        orgId,
        integration.id,
        integration.provider,
        message.provider_message_id,
        message.thread_id,
        message.from_address,
        message.to_addresses,
        message.subject,
        message.snippet,
        message.body_text,
        message.received_at,
        classification.classification,
        classification.confidence,
        hash,
      ],
    );
    const messageId = inserted.rows[0].id as string;
    for (const att of message.attachments) {
      const bytes = Buffer.from(att.content_base64, 'base64');
      if (bytes.length === 0) continue;
      if (bytes.length > MAX_ATTACHMENT_BYTES) {
        throw new Error(`Attachment ${att.filename} exceeds the 10MB limit`);
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const doc = await client.query(
        `INSERT INTO documents
           (organization_id, type, original_filename, storage_key, mime_type, size_bytes,
            sha256, source, source_message_id, malware_scan_status)
         VALUES ($1, 'other', $2, $3, $4, $5, $6, 'email', $7, 'pending')
         RETURNING id`,
        [
          orgId,
          att.filename,
          `email/${message.provider_message_id}/${att.filename}`,
          att.mime_type,
          bytes.length,
          sha256,
          message.provider_message_id,
        ],
      );
      await client.query(
        `INSERT INTO email_attachments
           (organization_id, email_message_id, document_id, filename, mime_type, size_bytes, sha256, content)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          orgId,
          messageId,
          doc.rows[0].id as string,
          att.filename,
          att.mime_type,
          bytes.length,
          sha256,
          bytes,
        ],
      );
    }
    return messageId;
  });
  return { created: Boolean(created) };
}

/** Run one poll-based sync for an integration. Safe to re-run: duplicates are skipped. */
export async function syncIntegration(
  organizationId: string,
  integrationId: string,
): Promise<SyncResult> {
  const integration = await queryOne<IntegrationRow>(
    `SELECT id, organization_id, provider, status, configuration, last_sync_at, last_error
     FROM integrations WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [integrationId, organizationId],
  );
  if (!integration) {
    throw new ApiError('INTEGRATION_ERROR', 404, 'Integration not found');
  }
  const run = await queryOne<{ id: string }>(
    `INSERT INTO email_sync_runs (organization_id, integration_id, provider, status)
     VALUES ($1, $2, $3, 'running') RETURNING id`,
    [organizationId, integration.id, integration.provider],
  );
  const runId = run!.id;
  let fetched = 0;
  let created = 0;
  let duplicates = 0;
  try {
    const { accessToken, provider } = await accessTokenFor(integration);
    const messages = await provider.listMessages(accessToken, 50);
    fetched = messages.length;
    for (const message of messages) {
      const result = await storeMessage(organizationId, integration, message);
      if (result.created) created += 1;
      else duplicates += 1;
    }
    await query(
      `UPDATE email_sync_runs SET status = 'completed', messages_fetched = $1, messages_new = $2,
         duplicates_skipped = $3, ended_at = now() WHERE id = $4`,
      [fetched, created, duplicates, runId],
    );
    await query(
      `UPDATE integrations SET status = 'connected', last_sync_at = now(), last_error = NULL,
         updated_at = now() WHERE id = $1`,
      [integration.id],
    );
    await audit({
      organization_id: organizationId,
      actor_type: 'system',
      actor_id: 'email-sync',
      action: 'email.sync.completed',
      subject_type: 'integration',
      subject_id: integration.id,
      details: { provider: integration.provider, fetched, created, duplicates },
    });
    return {
      sync_run_id: runId,
      messages_fetched: fetched,
      messages_new: created,
      duplicates_skipped: duplicates,
      status: 'completed',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown sync error';
    logger.error({ err, integration_id: integration.id }, 'Email sync failed');
    await query(
      `UPDATE email_sync_runs SET status = 'failed', messages_fetched = $1, messages_new = $2,
         duplicates_skipped = $3, error = $4, ended_at = now() WHERE id = $5`,
      [fetched, created, duplicates, message, runId],
    );
    await query(
      `UPDATE integrations SET status = 'error', last_error = $1, updated_at = now() WHERE id = $2`,
      [message, integration.id],
    );
    return {
      sync_run_id: runId,
      messages_fetched: fetched,
      messages_new: created,
      duplicates_skipped: duplicates,
      status: 'failed',
      error: message,
    };
  }
}

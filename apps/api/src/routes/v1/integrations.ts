import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../../config';
import { query, queryOne, withTransaction } from '../../db';
import { conflict, forbidden, notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import { encryptSecret } from '../../services/cryptoService';
import { GmailProvider, OutlookProvider, type EmailProvider } from '../../services/emailProviders';
import { syncIntegration } from '../../services/emailSyncService';
import { enqueueJob } from '../../services/queue';

/**
 * Email integrations (v0.4.0): Gmail OAuth, Outlook (Microsoft Graph)
 * architecture, secure token storage, poll-based sync, attachment
 * retrieval, classification, duplicate detection, health monitoring.
 *
 * No live account is connected by this code alone: authorize refuses
 * honestly (503) until the provider OAuth client is configured, and the
 * callback stores tokens encrypted with AES-256-GCM, never plaintext.
 * A mock provider (configuration.mode === 'mock') exists for development
 * and tests only and is rejected in production.
 */

export const integrationsRouter = Router();

const PROVIDERS = ['gmail', 'outlook'] as const;
type ProviderName = (typeof PROVIDERS)[number];

function providerClient(provider: ProviderName): EmailProvider {
  return provider === 'outlook' ? new OutlookProvider() : new GmailProvider();
}

function pagination(req: Request): { page: number; perPage: number; offset: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

function parseProvider(req: Request): ProviderName {
  const provider = req.params.provider;
  if (provider !== 'gmail' && provider !== 'outlook') throw notFound('Unknown provider');
  return provider;
}

async function auditAction(
  req: Request,
  action: string,
  subjectId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await audit({
    organization_id: req.user!.organization_id,
    user_id: req.user!.id,
    actor_type: 'user',
    actor_id: req.user!.id,
    action,
    subject_type: 'integration',
    subject_id: subjectId,
    details,
    ip_address: req.ip,
  });
}

interface IntegrationRow {
  id: string;
  organization_id: string;
  provider: string;
  status: string;
  configuration: unknown;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

const INTEGRATION_COLUMNS = `id, organization_id, provider, status, configuration, last_sync_at, last_error, created_at, updated_at FROM integrations`;

// --- OAuth callback (exported: app.ts mounts it BEFORE the /v1 router) ---
// Root-mounted routers (fleet, workflows, approvals, ...) start with
// router.use(requireAuth) that applies to every /v1/* path, so an
// unauthenticated callback registered inside this router could never be
// reached. The callback is therefore mounted at app level, ahead of /v1;
// the signed state token (10 min, JWT_SECRET) is its authentication.

export async function oauthCallbackHandler(req: Request, res: Response): Promise<void> {
  const provider = parseProvider(req);
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!code || !state) throw validationError('Missing code or state in the OAuth callback');
  let decoded: { org: string; provider: string; nonce: string };
  try {
    decoded = jwt.verify(state, config.JWT_SECRET, { algorithms: ['HS256'] }) as typeof decoded;
  } catch {
    throw forbidden('Invalid or expired OAuth state');
  }
  if (decoded.provider !== provider) throw forbidden('OAuth state does not match this provider');
  const client = providerClient(provider);
  const tokens = await client.exchangeCode(code);
  const expiresAt = tokens.expires_in
    ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
    : null;
  const integration = await withTransaction(async (tx) => {
    const existing = await tx.query(
      `SELECT id FROM integrations WHERE organization_id = $1 AND provider = $2 AND deleted_at IS NULL`,
      [decoded.org, provider],
    );
    let id: string;
    if (existing.rows.length > 0) {
      id = existing.rows[0].id as string;
      await tx.query(
        `UPDATE integrations SET status = 'connected', last_error = NULL, updated_at = now() WHERE id = $1`,
        [id],
      );
    } else {
      const inserted = await tx.query(
        `INSERT INTO integrations (organization_id, provider, status) VALUES ($1, $2, 'connected') RETURNING id`,
        [decoded.org, provider],
      );
      id = inserted.rows[0].id as string;
    }
    await tx.query(`DELETE FROM integration_credentials WHERE integration_id = $1`, [id]);
    await tx.query(
      `INSERT INTO integration_credentials
         (organization_id, integration_id, access_token_encrypted, refresh_token_encrypted,
          token_expires_at, scopes, external_account_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        decoded.org,
        id,
        encryptSecret(tokens.access_token),
        tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
        expiresAt,
        tokens.scope ? tokens.scope.split(' ') : null,
        tokens.external_account_id ?? null,
      ],
    );
    return id;
  });
  await audit({
    organization_id: decoded.org,
    actor_type: 'system',
    actor_id: 'oauth-callback',
    action: 'integration.connected',
    subject_type: 'integration',
    subject_id: integration,
    details: { provider },
  });
  res.status(200).json({
    data: { connected: true, provider, integration_id: integration },
  });
}

// --- Authenticated routes ---

integrationsRouter.use(requireAuth, tenantContext, idempotency);

integrationsRouter.get('/', requirePermission('integrations:view'), async (req, res) => {
  const rows = await query<IntegrationRow>(
    `SELECT ${INTEGRATION_COLUMNS} WHERE organization_id = $1 AND deleted_at IS NULL ORDER BY provider`,
    [req.user!.organization_id],
  );
  res.status(200).json({ data: rows });
});

const createSchema = z.object({
  provider: z.enum(PROVIDERS),
  configuration: z.record(z.unknown()).optional(),
});

integrationsRouter.post(
  '/',
  requirePermission('integrations:manage'),
  validateBody(createSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof createSchema>;
    const mode = (body.configuration as { mode?: string } | undefined)?.mode;
    if (mode === 'mock' && config.NODE_ENV === 'production') {
      throw validationError('The mock provider is not available in production');
    }
    if (mode !== undefined && mode !== 'mock') {
      throw validationError('Unknown integration mode');
    }
    const existing = await queryOne<{ id: string }>(
      `SELECT id FROM integrations WHERE organization_id = $1 AND provider = $2 AND deleted_at IS NULL`,
      [req.user!.organization_id, body.provider],
    );
    if (existing) throw conflict(`A ${body.provider} integration already exists`);
    const inserted = await queryOne<{ id: string }>(
      `INSERT INTO integrations (organization_id, provider, status, configuration)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [
        req.user!.organization_id,
        body.provider,
        mode === 'mock' ? 'connected' : 'disconnected',
        body.configuration ? JSON.stringify(body.configuration) : null,
      ],
    );
    await auditAction(req, 'integration.created', inserted!.id, {
      provider: body.provider,
      mode: mode ?? 'live',
    });
    res.status(201).json({ data: { id: inserted!.id, provider: body.provider } });
  },
);

integrationsRouter.get(
  '/:provider',
  requirePermission('integrations:view'),
  async (req: Request, res: Response) => {
    const provider = parseProvider(req);
    const row = await queryOne<IntegrationRow>(
      `SELECT ${INTEGRATION_COLUMNS} WHERE organization_id = $1 AND provider = $2 AND deleted_at IS NULL`,
      [req.user!.organization_id, provider],
    );
    if (!row) throw notFound(`${provider} integration not found`);
    res.status(200).json({ data: row });
  },
);

integrationsRouter.post(
  '/:provider/authorize',
  requirePermission('integrations:manage'),
  async (req: Request, res: Response) => {
    const provider = parseProvider(req);
    const client = providerClient(provider);
    // State is a short-lived signed token: the callback trusts it without a session.
    const state = jwt.sign(
      { org: req.user!.organization_id, provider, nonce: cryptoRandom() },
      config.JWT_SECRET,
      { expiresIn: '10m' },
    );
    const authorizationUrl = client.buildAuthorizationUrl(state);
    res.status(200).json({ data: { authorization_url: authorizationUrl, state } });
  },
);

function cryptoRandom(): string {
  // A nonce for the OAuth state token.
  return randomBytes(16).toString('hex');
}

integrationsRouter.post(
  '/:provider/disconnect',
  requirePermission('integrations:manage'),
  async (req: Request, res: Response) => {
    const provider = parseProvider(req);
    const row = await queryOne<IntegrationRow>(
      `SELECT ${INTEGRATION_COLUMNS} WHERE organization_id = $1 AND provider = $2 AND deleted_at IS NULL`,
      [req.user!.organization_id, provider],
    );
    if (!row) throw notFound(`${provider} integration not found`);
    await withTransaction(async (tx) => {
      await tx.query(`DELETE FROM integration_credentials WHERE integration_id = $1`, [row.id]);
      await tx.query(
        `UPDATE integrations SET status = 'disconnected', last_error = NULL, updated_at = now() WHERE id = $1`,
        [row.id],
      );
    });
    await auditAction(req, 'integration.disconnected', row.id, { provider });
    res.status(200).json({ data: { disconnected: true, provider } });
  },
);

integrationsRouter.post(
  '/:provider/sync',
  requirePermission('integrations:manage'),
  async (req: Request, res: Response) => {
    const provider = parseProvider(req);
    const row = await queryOne<IntegrationRow>(
      `SELECT ${INTEGRATION_COLUMNS} WHERE organization_id = $1 AND provider = $2 AND deleted_at IS NULL`,
      [req.user!.organization_id, provider],
    );
    if (!row) throw notFound(`${provider} integration not found`);
    if (config.QUEUE_ENABLED) {
      const jobId = await enqueueJob(
        'email.sync',
        { integration_id: row.id, organization_id: req.user!.organization_id },
        `sync-${row.id}-${Date.now()}`,
      );
      res.status(202).json({ data: { queued: true, job_id: jobId } });
      return;
    }
    const result = await syncIntegration(req.user!.organization_id, row.id);
    res.status(200).json({ data: result });
  },
);

integrationsRouter.get(
  '/:provider/health',
  requirePermission('integrations:view'),
  async (req: Request, res: Response) => {
    const provider = parseProvider(req);
    const row = await queryOne<IntegrationRow>(
      `SELECT ${INTEGRATION_COLUMNS} WHERE organization_id = $1 AND provider = $2 AND deleted_at IS NULL`,
      [req.user!.organization_id, provider],
    );
    if (!row) throw notFound(`${provider} integration not found`);
    const creds = await queryOne<{
      token_expires_at: string | null;
      external_account_id: string | null;
    }>(
      `SELECT token_expires_at, external_account_id FROM integration_credentials WHERE integration_id = $1`,
      [row.id],
    );
    const lastRun = await queryOne<{
      id: string;
      status: string;
      messages_fetched: number;
      messages_new: number;
      duplicates_skipped: number;
      error: string | null;
      started_at: string;
      ended_at: string | null;
    }>(
      `SELECT id, status, messages_fetched, messages_new, duplicates_skipped, error, started_at, ended_at
       FROM email_sync_runs WHERE integration_id = $1 ORDER BY started_at DESC LIMIT 1`,
      [row.id],
    );
    const counts = await queryOne<{ total: string; unprocessed: string }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE status = 'new')::text AS unprocessed
       FROM email_messages WHERE integration_id = $1`,
      [row.id],
    );
    const tokenExpired =
      creds?.token_expires_at != null && new Date(creds.token_expires_at).getTime() <= Date.now();
    res.status(200).json({
      data: {
        provider,
        status: row.status,
        connected: row.status === 'connected',
        token_expires_at: creds?.token_expires_at ?? null,
        token_expired: tokenExpired,
        external_account_id: creds?.external_account_id ?? null,
        last_sync_at: row.last_sync_at,
        last_error: row.last_error,
        last_sync_run: lastRun,
        messages_total: Number(counts?.total ?? 0),
        messages_unprocessed: Number(counts?.unprocessed ?? 0),
      },
    });
  },
);

integrationsRouter.get(
  '/:provider/sync-runs',
  requirePermission('integrations:view'),
  async (req: Request, res: Response) => {
    const provider = parseProvider(req);
    const { page, perPage, offset } = pagination(req);
    const row = await queryOne<{ id: string }>(
      `SELECT id FROM integrations WHERE organization_id = $1 AND provider = $2 AND deleted_at IS NULL`,
      [req.user!.organization_id, provider],
    );
    if (!row) throw notFound(`${provider} integration not found`);
    const runs = await query(
      `SELECT id, provider, status, messages_fetched, messages_new, duplicates_skipped,
              error, started_at, ended_at
       FROM email_sync_runs WHERE integration_id = $1 ORDER BY started_at DESC LIMIT $2 OFFSET $3`,
      [row.id, perPage, offset],
    );
    res
      .status(200)
      .json({ data: runs, pagination: { page, per_page: perPage, total: runs.length } });
  },
);

interface EmailMessageRow {
  id: string;
  provider: string;
  provider_message_id: string;
  from_address: string;
  subject: string;
  snippet: string;
  received_at: string | null;
  classification: string;
  classification_confidence: number | null;
  status: string;
  duplicate_of_id: string | null;
  created_at: string;
}

integrationsRouter.get(
  '/:provider/messages',
  requirePermission('integrations:view'),
  async (req: Request, res: Response) => {
    const provider = parseProvider(req);
    const { page, perPage, offset } = pagination(req);
    const conditions = ['organization_id = $1', 'provider = $2'];
    const params: unknown[] = [req.user!.organization_id, provider];
    const classification =
      typeof req.query.classification === 'string' ? req.query.classification : null;
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const search = typeof req.query.search === 'string' ? req.query.search : null;
    if (classification) {
      params.push(classification);
      conditions.push(`classification = $${params.length}`);
    }
    if (status) {
      params.push(status);
      conditions.push(`status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(subject ILIKE $${params.length} OR from_address ILIKE $${params.length})`);
    }
    const where = `WHERE ${conditions.join(' AND ')}`;
    const rows = await query<EmailMessageRow>(
      `SELECT id, provider, provider_message_id, from_address, subject, snippet,
              received_at, classification, classification_confidence, status, duplicate_of_id, created_at
       FROM email_messages ${where}
       ORDER BY received_at DESC NULLS LAST, created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, perPage, offset],
    );
    const totalRow = await queryOne<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM email_messages ${where}`,
      params,
    );
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
    });
  },
);

integrationsRouter.get(
  '/:provider/messages/:id',
  requirePermission('integrations:view'),
  async (req: Request, res: Response) => {
    const provider = parseProvider(req);
    const row = await queryOne<Record<string, unknown>>(
      `SELECT em.*, COALESCE(json_agg(
           json_build_object('id', ea.id, 'filename', ea.filename, 'mime_type', ea.mime_type,
             'size_bytes', ea.size_bytes, 'sha256', ea.sha256, 'document_id', ea.document_id)
           ORDER BY ea.created_at) FILTER (WHERE ea.id IS NOT NULL), '[]') AS attachments
       FROM email_messages em
       LEFT JOIN email_attachments ea ON ea.email_message_id = em.id
       WHERE em.id = $1 AND em.organization_id = $2 AND em.provider = $3
       GROUP BY em.id`,
      [req.params.id, req.user!.organization_id, provider],
    );
    if (!row) throw notFound('Email message not found');
    res.status(200).json({ data: row });
  },
);

integrationsRouter.get(
  '/:provider/messages/:id/attachments/:attachmentId',
  requirePermission('integrations:view'),
  async (req: Request, res: Response) => {
    const provider = parseProvider(req);
    const row = await queryOne<{
      filename: string;
      mime_type: string | null;
      size_bytes: string | null;
      content: Buffer;
    }>(
      `SELECT ea.filename, ea.mime_type, ea.size_bytes, ea.content
       FROM email_attachments ea
       JOIN email_messages em ON em.id = ea.email_message_id
       WHERE ea.id = $1 AND ea.email_message_id = $2 AND em.organization_id = $3 AND em.provider = $4`,
      [req.params.attachmentId, req.params.id, req.user!.organization_id, provider],
    );
    if (!row) throw notFound('Attachment not found');
    // Content is returned base64 (Phase 4 moves bytes to object storage and
    // serves signed download URLs instead). Never log the content.
    res.status(200).json({
      data: {
        filename: row.filename,
        mime_type: row.mime_type,
        size_bytes: Number(row.size_bytes ?? 0),
        content_base64: row.content.toString('base64'),
      },
    });
  },
);

import jwt from 'jsonwebtoken';
import { config } from '../config';
import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { ApiError } from '../errors';
import { audit } from './auditService';
import { decryptSecret, encryptSecret } from './cryptoService';
import { getInvoice, getInvoiceItems } from './invoiceService';
import { QboClient, qboNotConfigured, type QboTokenResult } from './qboAdapter';

/**
 * Accounting integration (v0.6.4): QuickBooks Online connections,
 * customer mapping, and invoice synchronization.
 *
 * The bill-to party for a carrier invoice is usually the broker (the
 * broker pays the carrier); the customer (shipper) is the fallback.
 * A mapping links that party to its QuickBooks customer record. Tokens
 * are stored encrypted and refreshed before expiry; a 401 from
 * QuickBooks refreshes once and retries once. A synced invoice is
 * never pushed a second time — the sync row (unique per invoice per
 * connection) is the duplicate guard, and the same idempotency key is
 * reused across retries.
 *
 * No live QuickBooks account is connected by this code alone: with no
 * QBO_CLIENT_ID the authorize path refuses honestly (503). The adapter
 * is tested against a local stub QuickBooks server (tests/accounting).
 */

export interface AccountingConnectionRow {
  id: string;
  organization_id: string;
  provider: string;
  status: 'disconnected' | 'connected' | 'error';
  realm_id: string | null;
  company_name: string | null;
  token_expires_at: string | null;
  scopes: string[] | null;
  external_account_id: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerMappingRow {
  id: string;
  organization_id: string;
  party_type: 'customer' | 'broker';
  party_id: string;
  provider: string;
  external_customer_id: string;
  external_customer_name: string | null;
  synced_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SyncRunRow {
  id: string;
  organization_id: string;
  connection_id: string;
  direction: string;
  status: 'running' | 'succeeded' | 'failed';
  invoices_attempted: number;
  invoices_synced: number;
  invoices_failed: number;
  error: string | null;
  started_at: string;
  ended_at: string | null;
  created_at: string;
}

export interface InvoiceSyncRow {
  id: string;
  organization_id: string;
  invoice_id: string;
  connection_id: string;
  sync_run_id: string | null;
  external_invoice_id: string | null;
  status: 'pending' | 'synced' | 'failed';
  last_error: string | null;
  attempt_count: number;
  idempotency_key: string;
  synced_at: string | null;
  created_at: string;
  updated_at: string;
}

const CONNECTION_COLUMNS = `id, organization_id, provider, status, realm_id,
  company_name, token_expires_at, scopes, external_account_id, last_error,
  created_at, updated_at`;

const MAPPING_COLUMNS = `id, organization_id, party_type, party_id, provider,
  external_customer_id, external_customer_name, synced_at, created_at, updated_at`;

const SYNC_COLUMNS = `id, organization_id, invoice_id, connection_id, sync_run_id,
  external_invoice_id, status, last_error, attempt_count, idempotency_key,
  synced_at, created_at, updated_at`;

function toIso(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : value;
}

export function serializeConnection(row: AccountingConnectionRow): Record<string, unknown> {
  return {
    ...row,
    token_expires_at: toIso(row.token_expires_at),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

export function serializeMapping(row: CustomerMappingRow): Record<string, unknown> {
  return {
    ...row,
    synced_at: toIso(row.synced_at),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

export function serializeSyncRun(row: SyncRunRow): Record<string, unknown> {
  return {
    ...row,
    started_at: toIso(row.started_at),
    ended_at: toIso(row.ended_at),
    created_at: toIso(row.created_at),
  };
}

export function serializeInvoiceSync(row: InvoiceSyncRow): Record<string, unknown> {
  return {
    ...row,
    synced_at: toIso(row.synced_at),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

export async function getConnection(
  organizationId: string,
  provider = 'quickbooks',
): Promise<AccountingConnectionRow | null> {
  return queryOne<AccountingConnectionRow>(
    `SELECT ${CONNECTION_COLUMNS} FROM accounting_connections
     WHERE organization_id = $1 AND provider = $2`,
    [organizationId, provider],
  );
}

async function getConnectedConnection(
  organizationId: string,
  provider = 'quickbooks',
): Promise<AccountingConnectionRow> {
  const connection = await getConnection(organizationId, provider);
  if (!connection) throw conflict('No QuickBooks connection exists for this organization');
  if (connection.status !== 'connected')
    throw conflict(
      `The QuickBooks connection is '${connection.status}'. Reconnect it before syncing.`,
    );
  if (!connection.realm_id)
    throw conflict('The QuickBooks connection has no company (realm) id. Reconnect it.');
  return connection;
}

/** Build the Intuit authorization URL; 503 until QBO_CLIENT_ID is set. */
export function buildQboAuthorizationUrl(organizationId: string): {
  authorization_url: string;
  state: string;
} {
  const client = new QboClient();
  const state = jwt.sign(
    { org: organizationId, provider: 'quickbooks', nonce: Math.random().toString(36).slice(2) },
    config.JWT_SECRET,
    { expiresIn: '10m' },
  );
  return { authorization_url: client.buildAuthorizationUrl(state), state };
}

export interface QboCallbackResult {
  connected: boolean;
  provider: string;
  connection_id: string;
}

/**
 * OAuth callback: exchange the code, store tokens encrypted, mark the
 * connection connected. Called from the root-mounted callback route
 * (unauthenticated; the signed state token is its authentication).
 */
export async function handleQboCallback(
  code: string,
  state: string,
  realmId?: string,
): Promise<QboCallbackResult> {
  if (!code || !state) throw validationError('Missing code or state in the OAuth callback');
  let decoded: { org: string; provider: string };
  try {
    decoded = jwt.verify(state, config.JWT_SECRET, { algorithms: ['HS256'] }) as typeof decoded;
  } catch {
    throw new ApiError('FORBIDDEN', 403, 'Invalid or expired OAuth state');
  }
  if (decoded.provider !== 'quickbooks')
    throw new ApiError('FORBIDDEN', 403, 'OAuth state does not match this provider');
  const client = new QboClient();
  const tokens = await client.exchangeCode(code, realmId);
  const expiresAt = tokens.expires_in
    ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
    : null;
  const connectionId = await withTransaction(async (tx) => {
    const existing = await tx.query<{ id: string }>(
      `SELECT id FROM accounting_connections WHERE organization_id = $1 AND provider = 'quickbooks'`,
      [decoded.org],
    );
    if (existing.rows.length > 0) {
      const id = existing.rows[0].id as string;
      await tx.query(
        `UPDATE accounting_connections
         SET status = 'connected', realm_id = $2, access_token_encrypted = $3,
             refresh_token_encrypted = $4, token_expires_at = $5,
             scopes = $6, external_account_id = $7, last_error = NULL, updated_at = now()
         WHERE id = $1`,
        [
          id,
          tokens.realm_id ?? null,
          encryptSecret(tokens.access_token),
          tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
          expiresAt,
          tokens.scope ? tokens.scope.split(' ') : null,
          tokens.realm_id ?? null,
        ],
      );
      return id;
    }
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO accounting_connections
         (organization_id, provider, status, realm_id, access_token_encrypted,
          refresh_token_encrypted, token_expires_at, scopes, external_account_id)
       VALUES ($1, 'quickbooks', 'connected', $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        decoded.org,
        tokens.realm_id ?? null,
        encryptSecret(tokens.access_token),
        tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
        expiresAt,
        tokens.scope ? tokens.scope.split(' ') : null,
        tokens.realm_id ?? null,
      ],
    );
    return inserted.rows[0].id as string;
  });
  await audit({
    organization_id: decoded.org,
    actor_type: 'system',
    actor_id: 'oauth-callback',
    action: 'accounting.connected',
    subject_type: 'accounting_connection',
    subject_id: connectionId,
    details: { provider: 'quickbooks', realm_id: tokens.realm_id ?? null },
  });
  return { connected: true, provider: 'quickbooks', connection_id: connectionId };
}

/** Disconnect: tokens are deleted, never merely hidden. */
export async function disconnectConnection(organizationId: string): Promise<void> {
  const connection = await getConnection(organizationId);
  if (!connection) throw notFound('QuickBooks connection not found');
  await query(
    `UPDATE accounting_connections
     SET status = 'disconnected', access_token_encrypted = NULL,
         refresh_token_encrypted = NULL, token_expires_at = NULL,
         last_error = NULL, updated_at = now()
     WHERE id = $1`,
    [connection.id],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: 'user',
    action: 'accounting.disconnected',
    subject_type: 'accounting_connection',
    subject_id: connection.id,
    details: { provider: 'quickbooks' },
  });
}

async function loadEncryptedTokens(
  connectionId: string,
): Promise<{ accessToken: string | null; refreshToken: string | null }> {
  const row = await queryOne<{
    access_token_encrypted: string | null;
    refresh_token_encrypted: string | null;
  }>(
    `SELECT access_token_encrypted, refresh_token_encrypted
     FROM accounting_connections WHERE id = $1`,
    [connectionId],
  );
  return {
    accessToken: row?.access_token_encrypted ? decryptSecret(row.access_token_encrypted) : null,
    refreshToken: row?.refresh_token_encrypted ? decryptSecret(row.refresh_token_encrypted) : null,
  };
}

async function storeRefreshedTokens(connectionId: string, tokens: QboTokenResult): Promise<void> {
  const expiresAt = tokens.expires_in
    ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
    : null;
  await query(
    `UPDATE accounting_connections
     SET access_token_encrypted = $2, refresh_token_encrypted = $3,
         token_expires_at = $4, updated_at = now()
     WHERE id = $1`,
    [
      connectionId,
      encryptSecret(tokens.access_token),
      tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
      expiresAt,
    ],
  );
}

/**
 * Return a usable access token, refreshing first when it is expired
 * (or about to expire). Throws a 409 when the connection has no
 * refresh token left — the owner must reconnect.
 */
export async function getValidAccessToken(connection: AccountingConnectionRow): Promise<string> {
  const tokens = await loadEncryptedTokens(connection.id);
  const expiresAt = connection.token_expires_at
    ? new Date(connection.token_expires_at).getTime()
    : 0;
  if (tokens.accessToken && expiresAt > Date.now() + 60_000) return tokens.accessToken;
  if (!tokens.refreshToken)
    throw conflict('The QuickBooks connection has expired and has no refresh token. Reconnect it.');
  const refreshed = await new QboClient().refreshAccessToken(tokens.refreshToken);
  await storeRefreshedTokens(connection.id, refreshed);
  return refreshed.access_token;
}

/**
 * Run a QuickBooks call with a fresh token; on a 401, refresh once and
 * retry once. The refresh is the recovery path for the common case
 * (the 60-minute access token lapsed between calls).
 */
async function callWithFreshToken<T>(
  connection: AccountingConnectionRow,
  fn: (accessToken: string) => Promise<T>,
): Promise<T> {
  let token = await getValidAccessToken(connection);
  try {
    return await fn(token);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      const tokens = await loadEncryptedTokens(connection.id);
      if (!tokens.refreshToken) throw err;
      const refreshed = await new QboClient().refreshAccessToken(tokens.refreshToken);
      await storeRefreshedTokens(connection.id, refreshed);
      token = refreshed.access_token;
      return fn(token);
    }
    throw err;
  }
}

/** The bill-to party: the broker pays the carrier; the customer is the fallback. */
async function resolveBillToParty(
  organizationId: string,
  invoice: { broker_id: string | null; customer_id: string | null },
): Promise<{
  party_type: 'customer' | 'broker';
  party_id: string;
  name: string;
  email: string | null;
}> {
  if (invoice.broker_id) {
    const broker = await queryOne<{ id: string; name: string; email: string | null }>(
      `SELECT id, name, email FROM brokers WHERE id = $1 AND organization_id = $2`,
      [invoice.broker_id, organizationId],
    );
    if (broker)
      return { party_type: 'broker', party_id: broker.id, name: broker.name, email: broker.email };
  }
  if (invoice.customer_id) {
    const customer = await queryOne<{
      id: string;
      name: string;
      email: string | null;
      billing_email: string | null;
    }>(
      `SELECT id, name, email, billing_email FROM customers
       WHERE id = $1 AND organization_id = $2`,
      [invoice.customer_id, organizationId],
    );
    if (customer)
      return {
        party_type: 'customer',
        party_id: customer.id,
        name: customer.name,
        email: customer.billing_email ?? customer.email,
      };
  }
  throw conflict('This invoice has no broker or customer to map to QuickBooks');
}

export async function getCustomerMapping(
  organizationId: string,
  partyType: 'customer' | 'broker',
  partyId: string,
): Promise<CustomerMappingRow | null> {
  return queryOne<CustomerMappingRow>(
    `SELECT ${MAPPING_COLUMNS} FROM accounting_customer_mappings
     WHERE organization_id = $1 AND party_type = $2 AND party_id = $3 AND provider = 'quickbooks'`,
    [organizationId, partyType, partyId],
  );
}

export async function listCustomerMappings(organizationId: string): Promise<CustomerMappingRow[]> {
  return query<CustomerMappingRow>(
    `SELECT ${MAPPING_COLUMNS} FROM accounting_customer_mappings
     WHERE organization_id = $1 AND provider = 'quickbooks' ORDER BY created_at, id`,
    [organizationId],
  );
}

/**
 * Ensure a QuickBooks customer exists for the party and a mapping row
 * is stored. Reuses the QuickBooks customer when one already exists
 * under the same display name (no duplicate customers); otherwise
 * creates it. Returns the mapping.
 */
export async function ensureCustomerMapping(
  organizationId: string,
  userId: string,
  partyType: 'customer' | 'broker',
  partyId: string,
): Promise<CustomerMappingRow> {
  const existing = await getCustomerMapping(organizationId, partyType, partyId);
  if (existing) return existing;
  const table = partyType === 'broker' ? 'brokers' : 'customers';
  const party = await queryOne<{ id: string; name: string; email: string | null }>(
    `SELECT id, name, email FROM ${table} WHERE id = $1 AND organization_id = $2`,
    [partyId, organizationId],
  );
  if (!party) throw notFound(`${partyType === 'broker' ? 'Broker' : 'Customer'} not found`);
  const connection = await getConnectedConnection(organizationId);
  const client = new QboClient();
  const realmId = connection.realm_id!;
  const qboCustomer = await callWithFreshToken(connection, async (token) => {
    const found = await client.findCustomerByName(token, realmId, party.name);
    if (found) return found;
    return client.createCustomer(token, realmId, {
      display_name: party.name,
      email: party.email,
    });
  });
  const inserted = await queryOne<CustomerMappingRow>(
    `INSERT INTO accounting_customer_mappings
       (organization_id, party_type, party_id, provider, external_customer_id,
        external_customer_name, synced_at)
     VALUES ($1, $2, $3, 'quickbooks', $4, $5, now())
     ON CONFLICT (organization_id, party_type, party_id, provider) DO NOTHING
     RETURNING ${MAPPING_COLUMNS}`,
    [organizationId, partyType, partyId, qboCustomer.Id, qboCustomer.DisplayName],
  );
  const mapping = inserted ?? (await getCustomerMapping(organizationId, partyType, partyId))!;
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'accounting.customer_mapped',
    subject_type: 'accounting_customer_mapping',
    subject_id: mapping.id,
    details: {
      party_type: partyType,
      party_id: partyId,
      external_customer_id: qboCustomer.Id,
    },
  });
  return mapping;
}

export interface SyncInvoiceResult {
  sync: Record<string, unknown>;
  run: Record<string, unknown>;
  duplicate: boolean;
  external_invoice_id: string | null;
}

function toDateString(value: Date | string | null): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  // pg parses DATE columns as local-midnight Dates; toISOString() is UTC
  // and shifts the day back in timezones east of UTC. Format from local
  // parts so the calendar date round-trips in any timezone.
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, '0');
  const d = String(value.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Push one approved invoice to QuickBooks. Duplicate-safe: a synced
 * invoice returns its existing external id without a second QuickBooks
 * call. A failed sync is recorded with its error and can be retried
 * (same idempotency key, attempt_count increments). The invoice status
 * is NOT changed here — the submission flow (v0.6.5) owns status
 * transitions; this is the accounting sync, not the submission.
 */
export async function syncInvoiceToQbo(
  organizationId: string,
  userId: string,
  invoiceId: string,
): Promise<SyncInvoiceResult> {
  const invoice = await getInvoice(organizationId, invoiceId);
  if (!invoice) throw notFound('Invoice not found');
  if (!['approved', 'submitted'].includes(invoice.status))
    throw conflict(
      `Only an approved invoice can be synced to QuickBooks (invoice is '${invoice.status}')`,
    );
  const connection = await getConnectedConnection(organizationId);
  const realmId = connection.realm_id!;

  const existingSync = await queryOne<InvoiceSyncRow>(
    `SELECT ${SYNC_COLUMNS} FROM accounting_invoice_syncs
     WHERE organization_id = $1 AND invoice_id = $2 AND connection_id = $3`,
    [organizationId, invoiceId, connection.id],
  );
  if (existingSync && existingSync.status === 'synced') {
    const run = existingSync.sync_run_id
      ? await queryOne<SyncRunRow>(
          `SELECT id, organization_id, connection_id, direction, status,
                  invoices_attempted, invoices_synced, invoices_failed, error,
                  started_at, ended_at, created_at
           FROM accounting_sync_runs WHERE id = $1`,
          [existingSync.sync_run_id],
        )
      : null;
    return {
      sync: serializeInvoiceSync(existingSync),
      run: run ? serializeSyncRun(run) : {},
      duplicate: true,
      external_invoice_id: existingSync.external_invoice_id,
    };
  }

  const run = await queryOne<SyncRunRow>(
    `INSERT INTO accounting_sync_runs
       (organization_id, connection_id, direction, status, invoices_attempted)
     VALUES ($1, $2, 'push', 'running', 1) RETURNING
       id, organization_id, connection_id, direction, status,
       invoices_attempted, invoices_synced, invoices_failed, error,
       started_at, ended_at, created_at`,
    [organizationId, connection.id],
  );
  const runId = run!.id;
  const idempotencyKey = `qbo:${invoiceId}:${connection.id}`;
  const syncRow = await queryOne<InvoiceSyncRow>(
    `INSERT INTO accounting_invoice_syncs
       (organization_id, invoice_id, connection_id, sync_run_id,
        status, attempt_count, idempotency_key)
     VALUES ($1, $2, $3, $4, 'pending', 1, $5)
     ON CONFLICT (organization_id, invoice_id, connection_id)
     DO UPDATE SET sync_run_id = EXCLUDED.sync_run_id, status = 'pending',
       attempt_count = accounting_invoice_syncs.attempt_count + 1,
       last_error = NULL, updated_at = now()
     RETURNING ${SYNC_COLUMNS}`,
    [organizationId, invoiceId, connection.id, runId, idempotencyKey],
  );
  const sync = syncRow!;

  try {
    const party = await resolveBillToParty(organizationId, invoice);
    const mapping = await ensureCustomerMapping(
      organizationId,
      userId,
      party.party_type,
      party.party_id,
    );
    const items = await getInvoiceItems(organizationId, invoiceId);
    const load = await queryOne<{ load_number: string | null }>(
      `SELECT load_number FROM loads WHERE id = $1 AND organization_id = $2`,
      [invoice.load_id, organizationId],
    );
    const client = new QboClient();
    const qboInvoice = await callWithFreshToken(connection, (token) =>
      client.createInvoice(token, realmId, {
        customer_ref: mapping.external_customer_id,
        doc_number: invoice.invoice_number,
        txn_date: toDateString(invoice.issue_date),
        due_date: toDateString(invoice.due_date),
        currency: invoice.currency,
        lines: items.map((item) => ({
          description: item.description,
          amount_cents: item.amount_cents,
        })),
        private_note: load?.load_number ? `Load ${load.load_number}` : null,
      }),
    );
    const updated = await queryOne<InvoiceSyncRow>(
      `UPDATE accounting_invoice_syncs
       SET status = 'synced', external_invoice_id = $2, synced_at = now(),
           last_error = NULL, updated_at = now()
       WHERE id = $1 RETURNING ${SYNC_COLUMNS}`,
      [sync.id, qboInvoice.Id],
    );
    await query(
      `UPDATE accounting_sync_runs
       SET status = 'succeeded', invoices_synced = 1, ended_at = now()
       WHERE id = $1`,
      [runId],
    );
    await query(
      `UPDATE invoices SET external_invoice_id = $2, updated_at = now()
       WHERE id = $1 AND organization_id = $3 AND external_invoice_id IS NULL`,
      [invoiceId, qboInvoice.Id, organizationId],
    );
    await audit({
      organization_id: organizationId,
      user_id: userId,
      actor_type: 'user',
      actor_id: userId,
      action: 'accounting.invoice_synced',
      subject_type: 'invoice',
      subject_id: invoiceId,
      details: {
        provider: 'quickbooks',
        external_invoice_id: qboInvoice.Id,
        sync_run_id: runId,
      },
    });
    const finishedRun = await queryOne<SyncRunRow>(
      `SELECT id, organization_id, connection_id, direction, status,
              invoices_attempted, invoices_synced, invoices_failed, error,
              started_at, ended_at, created_at
       FROM accounting_sync_runs WHERE id = $1`,
      [runId],
    );
    return {
      sync: serializeInvoiceSync(updated!),
      run: serializeSyncRun(finishedRun!),
      duplicate: false,
      external_invoice_id: qboInvoice.Id,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown sync error';
    await query(
      `UPDATE accounting_invoice_syncs
       SET status = 'failed', last_error = $2, updated_at = now() WHERE id = $1`,
      [sync.id, message],
    );
    await query(
      `UPDATE accounting_sync_runs
       SET status = 'failed', invoices_failed = 1, error = $2, ended_at = now()
       WHERE id = $1`,
      [runId, message],
    );
    // Only an auth failure poisons the connection itself; a per-invoice
    // failure (missing party, provider 500) leaves it connected so the
    // next invoice can still sync.
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      await query(
        `UPDATE accounting_connections SET status = 'error', last_error = $2, updated_at = now()
         WHERE id = $1`,
        [connection.id, message],
      );
    }
    await audit({
      organization_id: organizationId,
      user_id: userId,
      actor_type: 'user',
      actor_id: userId,
      action: 'accounting.invoice_sync_failed',
      subject_type: 'invoice',
      subject_id: invoiceId,
      details: { provider: 'quickbooks', error: message, sync_run_id: runId },
    });
    throw err;
  }
}

export async function getInvoiceSync(
  organizationId: string,
  invoiceId: string,
): Promise<InvoiceSyncRow | null> {
  return queryOne<InvoiceSyncRow>(
    `SELECT ${SYNC_COLUMNS} FROM accounting_invoice_syncs
     WHERE organization_id = $1 AND invoice_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [organizationId, invoiceId],
  );
}

export async function listSyncRuns(
  organizationId: string,
  connectionId: string,
  limit = 25,
): Promise<SyncRunRow[]> {
  return query<SyncRunRow>(
    `SELECT id, organization_id, connection_id, direction, status,
            invoices_attempted, invoices_synced, invoices_failed, error,
            started_at, ended_at, created_at
     FROM accounting_sync_runs
     WHERE organization_id = $1 AND connection_id = $2
     ORDER BY started_at DESC LIMIT $3`,
    [organizationId, connectionId, limit],
  );
}

export async function getSyncRun(
  organizationId: string,
  runId: string,
): Promise<SyncRunRow | null> {
  return queryOne<SyncRunRow>(
    `SELECT id, organization_id, connection_id, direction, status,
            invoices_attempted, invoices_synced, invoices_failed, error,
            started_at, ended_at, created_at
     FROM accounting_sync_runs WHERE id = $1 AND organization_id = $2`,
    [runId, organizationId],
  );
}

export { qboNotConfigured };

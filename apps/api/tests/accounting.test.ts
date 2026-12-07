import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  app,
  closeTestResources,
  decideInvoiceApproval,
  loginWithMfaOnce,
  makeReadyInvoice,
  registerOrg,
  seedDeliveredLoad,
  type TestOrg,
} from './helpers';
import { query, queryOne } from '../src/db';

/**
 * Accounting integration tests (v0.6.4).
 *
 * The QuickBooks OAuth + Accounting API paths are tested against a
 * local stub QuickBooks server (the token and API base URLs are
 * env-overridable), so the token exchange, encrypted storage, customer
 * mapping, invoice sync, duplicate prevention, failure + retry, and
 * token refresh are exercised for real without an Intuit account.
 * Nothing here touches a live QuickBooks company.
 */

let qboServer: Server;
let qboBase = '';
let tokenCalls = 0;
let customerPosts = 0;
let invoicePosts = 0;
let failInvoiceCount = 0;
const qboCustomers = new Map<string, Record<string, unknown>>();
const qboInvoices = new Map<string, Record<string, unknown>>();

function stubTokenBody(): Record<string, unknown> {
  tokenCalls += 1;
  return {
    access_token: `stub-access-token-${tokenCalls}`,
    refresh_token: 'stub-refresh-token',
    expires_in: 3600,
    realmId: '934145000001',
    scope: 'com.intuit.quickbooks.accounting',
  };
}

beforeAll(async () => {
  qboServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'POST' && url.pathname === '/oauth2/v1/tokens/bearer') {
      send(200, stubTokenBody());
      return;
    }
    const company = url.pathname.match(/^\/v3\/company\/([^/]+)\/(.+)$/);
    if (!company) {
      send(404, { Fault: { Error: [{ Message: 'Not found' }] } });
      return;
    }
    const [, , resource] = company;
    if (req.method === 'GET' && resource === 'query') {
      const q = url.searchParams.get('query') ?? '';
      const match = q.match(/DisplayName = '((?:[^']|'')*)'/);
      const name = match?.[1]?.replace(/''/g, "'");
      const found = [...qboCustomers.values()].filter((c) => c.DisplayName === name);
      send(200, { QueryResponse: found.length > 0 ? { Customer: found } : {} });
      return;
    }
    if (req.method === 'POST' && resource === 'customer') {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        customerPosts += 1;
        const parsed = JSON.parse(body) as Record<string, unknown>;
        const customer = {
          Id: String(qboCustomers.size + 1),
          DisplayName: parsed.DisplayName,
          PrimaryEmailAddr: parsed.PrimaryEmailAddr ?? undefined,
        };
        qboCustomers.set(customer.Id, customer);
        send(200, { Customer: customer });
      });
      return;
    }
    if (req.method === 'POST' && resource === 'invoice') {
      if (failInvoiceCount > 0) {
        failInvoiceCount -= 1;
        send(500, {
          Fault: { Error: [{ Message: 'Stub QuickBooks failure', code: '500' }] },
        });
        return;
      }
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        invoicePosts += 1;
        const parsed = JSON.parse(body) as Record<string, unknown>;
        const total = Array.isArray(parsed.Line)
          ? (parsed.Line as Array<{ Amount?: number }>).reduce(
              (sum, line) => sum + (line.Amount ?? 0),
              0,
            )
          : 0;
        const invoice = {
          Id: String(qboInvoices.size + 1),
          DocNumber: parsed.DocNumber,
          Balance: total,
        };
        qboInvoices.set(invoice.Id, invoice);
        send(200, { Invoice: invoice });
      });
      return;
    }
    if (req.method === 'GET' && resource.startsWith('invoice/')) {
      const id = resource.slice('invoice/'.length);
      const found = qboInvoices.get(id);
      if (!found) {
        send(404, { Fault: { Error: [{ Message: 'Not found' }] } });
        return;
      }
      send(200, { Invoice: found });
      return;
    }
    send(404, { Fault: { Error: [{ Message: 'Not found' }] } });
  });
  await new Promise<void>((resolve) => {
    qboServer.listen(0, '127.0.0.1', () => resolve());
  });
  const address = qboServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  qboBase = `http://127.0.0.1:${port}`;
  process.env.QBO_TOKEN_URL = `${qboBase}/oauth2/v1/tokens/bearer`;
  process.env.QBO_API_BASE_URL = qboBase;
  process.env.QBO_CLIENT_ID = 'test-qbo-client-id';
  process.env.QBO_CLIENT_SECRET = 'test-qbo-client-secret';
});

afterAll(async () => {
  await closeTestResources();
  qboServer.close();
  delete process.env.QBO_TOKEN_URL;
  delete process.env.QBO_API_BASE_URL;
  delete process.env.QBO_CLIENT_ID;
  delete process.env.QBO_CLIENT_SECRET;
});

/** Connect an org to the stub QuickBooks via authorize + callback. */
async function connectQbo(org: TestOrg): Promise<void> {
  const auth = await request(app)
    .post('/v1/accounting/quickbooks/authorize')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
  expect(auth.status).toBe(200);
  const state = auth.body.data.state as string;
  const callback = await request(app).get(
    `/v1/accounting/quickbooks/callback?code=stub-auth-code&state=${encodeURIComponent(state)}&realmId=934145000001`,
  );
  expect(callback.status).toBe(200);
  expect(callback.body.data.connected).toBe(true);
}

/** An approved invoice (draft -> rate-checked -> ready -> approved via the center). */
async function makeApprovedInvoice(org: TestOrg): Promise<string> {
  const { loadId } = await seedDeliveredLoad(org.organization_id);
  const invoiceId = await makeReadyInvoice(org, loadId);
  const submitted = await request(app)
    .post(`/v1/invoices/${invoiceId}/submit-for-approval`)
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
  expect(submitted.status).toBe(200);
  const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
  const decided = await decideInvoiceApproval(mfaToken, invoiceId, 'approved');
  expect(decided.status).toBe(200);
  return invoiceId;
}

describe('quickbooks oauth', () => {
  it('refuses to authorize when the OAuth client is not configured', async () => {
    const org = await registerOrg('qbo-unconfigured');
    delete process.env.QBO_CLIENT_ID;
    const res = await request(app)
      .post('/v1/accounting/quickbooks/authorize')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('INTEGRATION_ERROR');
    process.env.QBO_CLIENT_ID = 'test-qbo-client-id';
  });

  it('builds an Intuit authorization URL with the accounting scope and a state token', async () => {
    const org = await registerOrg('qbo-authorize');
    const res = await request(app)
      .post('/v1/accounting/quickbooks/authorize')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(200);
    const url = res.body.data.authorization_url as string;
    expect(url).toContain('appcenter.intuit.com/connect/oauth2');
    expect(url).toContain('client_id=test-qbo-client-id');
    expect(url).toContain('com.intuit.quickbooks.accounting');
    expect(url).toContain('response_type=code');
    expect(typeof res.body.data.state).toBe('string');
  });

  it('exchanges a code via the stub and stores tokens encrypted, never plaintext', async () => {
    const org = await registerOrg('qbo-callback');
    await connectQbo(org);
    const row = await queryOne<{
      status: string;
      realm_id: string | null;
      access_token_encrypted: string | null;
      refresh_token_encrypted: string | null;
      token_expires_at: string | null;
    }>(
      `SELECT status, realm_id, access_token_encrypted, refresh_token_encrypted, token_expires_at
       FROM accounting_connections WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(row!.status).toBe('connected');
    expect(row!.realm_id).toBe('934145000001');
    expect(row!.access_token_encrypted).toMatch(/^v1:/);
    expect(row!.access_token_encrypted).not.toContain('stub-access-token');
    expect(row!.refresh_token_encrypted).toMatch(/^v1:/);
    expect(row!.refresh_token_encrypted).not.toContain('stub-refresh-token');
    expect(row!.token_expires_at).not.toBeNull();
    const status = await request(app)
      .get('/v1/accounting/quickbooks')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(status.status).toBe(200);
    expect(status.body.data.status).toBe('connected');
    expect(status.body.data).not.toHaveProperty('access_token_encrypted');
    expect(status.body.data).not.toHaveProperty('refresh_token_encrypted');
  });

  it('disconnect deletes the tokens', async () => {
    const org = await registerOrg('qbo-disconnect');
    await connectQbo(org);
    const res = await request(app)
      .post('/v1/accounting/quickbooks/disconnect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(200);
    const row = await queryOne<{
      status: string;
      access_token_encrypted: string | null;
    }>(
      `SELECT status, access_token_encrypted FROM accounting_connections WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(row!.status).toBe('disconnected');
    expect(row!.access_token_encrypted).toBeNull();
  });
});

describe('customer mapping', () => {
  it('creates the QuickBooks customer once and reuses it on the second map', async () => {
    const org = await registerOrg('qbo-map');
    await connectQbo(org);
    const { brokerId } = await seedDeliveredLoad(org.organization_id);
    const before = customerPosts;
    const first = await request(app)
      .post(`/v1/accounting/quickbooks/customers/${brokerId}/map`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ party_type: 'broker' });
    expect(first.status).toBe(200);
    expect(first.body.data.external_customer_id).toBeDefined();
    expect(customerPosts).toBe(before + 1);
    const second = await request(app)
      .post(`/v1/accounting/quickbooks/customers/${brokerId}/map`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ party_type: 'broker' });
    expect(second.status).toBe(200);
    expect(second.body.data.external_customer_id).toBe(first.body.data.external_customer_id);
    expect(customerPosts).toBe(before + 1);
    const list = await request(app)
      .get('/v1/accounting/quickbooks/customers')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.body.data).toHaveLength(1);
  });
});

describe('invoice sync', () => {
  it('syncs an approved invoice and records the external id', async () => {
    const org = await registerOrg('qbo-sync');
    await connectQbo(org);
    const invoiceId = await makeApprovedInvoice(org);
    const before = invoicePosts;
    const res = await request(app)
      .post(`/v1/accounting/quickbooks/sync/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.data.duplicate).toBe(false);
    expect(res.body.data.external_invoice_id).toBeDefined();
    expect(res.body.data.run.status).toBe('succeeded');
    expect(invoicePosts).toBe(before + 1);
    const row = await queryOne<{ external_invoice_id: string | null }>(
      `SELECT external_invoice_id FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    expect(row!.external_invoice_id).toBe(res.body.data.external_invoice_id);
    const sync = await request(app)
      .get(`/v1/accounting/quickbooks/sync/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(sync.body.data.status).toBe('synced');
    expect(sync.body.data.attempt_count).toBe(1);
  });

  it('never pushes a synced invoice a second time', async () => {
    const org = await registerOrg('qbo-dup');
    await connectQbo(org);
    const invoiceId = await makeApprovedInvoice(org);
    const first = await request(app)
      .post(`/v1/accounting/quickbooks/sync/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(first.status).toBe(200);
    const before = invoicePosts;
    const second = await request(app)
      .post(`/v1/accounting/quickbooks/sync/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(second.status).toBe(200);
    expect(second.body.data.duplicate).toBe(true);
    expect(second.body.data.external_invoice_id).toBe(first.body.data.external_invoice_id);
    expect(invoicePosts).toBe(before);
  });

  it('refuses to sync a draft invoice', async () => {
    const org = await registerOrg('qbo-draft');
    await connectQbo(org);
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const invoiceId = await makeReadyInvoice(org, loadId);
    const res = await request(app)
      .post(`/v1/accounting/quickbooks/sync/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(409);
  });

  it('refuses to sync with no connection', async () => {
    const org = await registerOrg('qbo-noconn');
    const invoiceId = await makeApprovedInvoice(org);
    const res = await request(app)
      .post(`/v1/accounting/quickbooks/sync/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(409);
  });

  it('records a provider failure and recovers on retry', async () => {
    const org = await registerOrg('qbo-retry');
    await connectQbo(org);
    const invoiceId = await makeApprovedInvoice(org);
    // Fail all three in-call attempts (fetchWithRetry retries 500s),
    // so the sync itself fails and the retry step can recover it.
    failInvoiceCount = 3;
    const failed = await request(app)
      .post(`/v1/accounting/quickbooks/sync/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(failed.status).toBe(502);
    const sync = await queryOne<{ status: string; attempt_count: number; last_error: string }>(
      `SELECT status, attempt_count, last_error FROM accounting_invoice_syncs WHERE invoice_id = $1`,
      [invoiceId],
    );
    expect(sync!.status).toBe('failed');
    expect(sync!.attempt_count).toBe(1);
    expect(sync!.last_error).toContain('Stub QuickBooks failure');
    const runs = await query<{ status: string }>(
      `SELECT status FROM accounting_sync_runs WHERE organization_id = $1 ORDER BY started_at DESC LIMIT 1`,
      [org.organization_id],
    );
    expect(runs[0].status).toBe('failed');
    const retried = await request(app)
      .post(`/v1/accounting/quickbooks/sync/${invoiceId}/retry`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(retried.status).toBe(200);
    expect(retried.body.data.duplicate).toBe(false);
    expect(retried.body.data.sync.status).toBe('synced');
    expect(retried.body.data.sync.attempt_count).toBe(2);
  });

  it('refreshes an expired access token before syncing', async () => {
    const org = await registerOrg('qbo-refresh');
    await connectQbo(org);
    await query(
      `UPDATE accounting_connections SET token_expires_at = now() - interval '1 hour'
       WHERE organization_id = $1`,
      [org.organization_id],
    );
    const invoiceId = await makeApprovedInvoice(org);
    const callsBefore = tokenCalls;
    const res = await request(app)
      .post(`/v1/accounting/quickbooks/sync/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(200);
    expect(tokenCalls).toBeGreaterThan(callsBefore);
    const row = await queryOne<{ token_expires_at: string | null }>(
      `SELECT token_expires_at FROM accounting_connections WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(new Date(row!.token_expires_at!).getTime()).toBeGreaterThan(Date.now());
  });
});

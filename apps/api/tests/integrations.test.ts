import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg } from './helpers';
import { query, queryOne } from '../src/db';
import { classifyEmail } from '../src/services/emailSyncService';

/**
 * Email integration tests (v0.4.0).
 *
 * The Gmail OAuth path is tested against a local stub token server (the
 * provider base URLs are env-overridable), so the token exchange, the
 * encrypted storage, and the callback are exercised for real without a
 * Google account. The sync path is tested with the mock provider, which
 * returns clearly-labelled synthetic messages.
 */

let tokenServer: Server;
let tokenUrl = '';

beforeAll(async () => {
  tokenServer = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        access_token: 'stub-access-token-abc123',
        refresh_token: 'stub-refresh-token-xyz789',
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/gmail.readonly',
      }),
    );
  });
  await new Promise<void>((resolve) => {
    tokenServer.listen(0, '127.0.0.1', () => resolve());
  });
  const address = tokenServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  tokenUrl = `http://127.0.0.1:${port}/token`;
  process.env.GOOGLE_TOKEN_URL = tokenUrl;
  process.env.GOOGLE_CLIENT_ID = 'test-google-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';
});

afterAll(async () => {
  await closeTestResources();
  tokenServer.close();
  delete process.env.GOOGLE_TOKEN_URL;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

describe('email classification', () => {
  it('labels rate confirmations, BOLs, invoices, and other mail', () => {
    expect(classifyEmail('Rate Confirmation - Load 1', 'Pickup Dallas').classification).toBe(
      'rate_confirmation',
    );
    expect(classifyEmail('BOL attached', 'Bill of lading for load 2').classification).toBe('bol');
    expect(classifyEmail('Invoice #44', 'Please pay this invoice').classification).toBe('invoice');
    expect(
      classifyEmail('Pickup update', 'Load 3 picks up tomorrow, driver confirmed').classification,
    ).toBe('load_related');
    expect(classifyEmail('Holiday hours', 'Our office is closed Monday').classification).toBe(
      'other',
    );
  });
});

describe('gmail oauth', () => {
  it('refuses to authorize when the OAuth client is not configured', async () => {
    const org = await registerOrg('oauth-unconfigured');
    delete process.env.GOOGLE_CLIENT_ID;
    const res = await request(app)
      .post('/v1/integrations/outlook/authorize')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('INTEGRATION_ERROR');
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id';
  });

  it('builds a Gmail authorization URL with the readonly scope and a state token', async () => {
    const org = await registerOrg('oauth-authorize');
    const res = await request(app)
      .post('/v1/integrations/gmail/authorize')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(200);
    const url = res.body.data.authorization_url as string;
    expect(url).toContain('accounts.google.com/o/oauth2/v2/auth');
    expect(url).toContain('client_id=test-google-client-id');
    expect(url).toContain('gmail.readonly');
    expect(url).toContain('access_type=offline');
    expect(typeof res.body.data.state).toBe('string');
  });

  it('exchanges a code via the stub token server and stores tokens encrypted, never plaintext', async () => {
    const org = await registerOrg('oauth-callback');
    const auth = await request(app)
      .post('/v1/integrations/gmail/authorize')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const state = auth.body.data.state as string;
    const res = await request(app).get(
      `/v1/integrations/gmail/callback?code=test-code-1&state=${encodeURIComponent(state)}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data.connected).toBe(true);
    const integration = await queryOne<{ id: string; status: string }>(
      `SELECT id, status FROM integrations WHERE organization_id = $1 AND provider = 'gmail'`,
      [org.organization_id],
    );
    expect(integration?.status).toBe('connected');
    const creds = await queryOne<{
      access_token_encrypted: string;
      refresh_token_encrypted: string;
      token_expires_at: string;
    }>(
      `SELECT access_token_encrypted, refresh_token_encrypted, token_expires_at
       FROM integration_credentials WHERE integration_id = $1`,
      [integration!.id],
    );
    expect(creds).not.toBeNull();
    expect(creds!.access_token_encrypted.startsWith('v1:')).toBe(true);
    expect(creds!.access_token_encrypted).not.toContain('stub-access-token-abc123');
    expect(creds!.refresh_token_encrypted).not.toContain('stub-refresh-token-xyz789');
    expect(new Date(creds!.token_expires_at).getTime()).toBeGreaterThan(Date.now());
  });

  it('rejects a callback with a forged state token', async () => {
    const res = await request(app).get(
      '/v1/integrations/gmail/callback?code=x&state=forged-state-token',
    );
    expect(res.status).toBe(403);
  });
});

describe('mock email sync', () => {
  it('syncs synthetic messages, classifies them, and skips duplicates on re-sync', async () => {
    const org = await registerOrg('mock-sync');
    const created = await request(app)
      .post('/v1/integrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ provider: 'gmail', configuration: { mode: 'mock' } });
    expect(created.status).toBe(201);

    const sync = await request(app)
      .post('/v1/integrations/gmail/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(sync.status).toBe(200);
    expect(sync.body.data.status).toBe('completed');
    expect(sync.body.data.messages_fetched).toBe(3);
    expect(sync.body.data.messages_new).toBe(2);
    expect(sync.body.data.duplicates_skipped).toBe(1);

    const messages = await request(app)
      .get('/v1/integrations/gmail/messages')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(messages.status).toBe(200);
    expect(messages.body.pagination.total).toBe(3);
    const rateCon = messages.body.data.find(
      (m: { classification: string; status: string }) =>
        m.classification === 'rate_confirmation' && m.status === 'new',
    );
    expect(rateCon).toBeDefined();
    expect(rateCon.status).toBe('new');
    const duplicate = messages.body.data.find((m: { status: string }) => m.status === 'duplicate');
    expect(duplicate).toBeDefined();
    expect(duplicate.duplicate_of_id).toBe(rateCon.id);

    // Re-sync: nothing new, everything is a duplicate.
    const resync = await request(app)
      .post('/v1/integrations/gmail/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(resync.body.data.messages_new).toBe(0);
    expect(resync.body.data.duplicates_skipped).toBe(3);

    const health = await request(app)
      .get('/v1/integrations/gmail/health')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(health.status).toBe(200);
    expect(health.body.data.connected).toBe(true);
    expect(health.body.data.messages_total).toBe(3);
    expect(health.body.data.messages_unprocessed).toBe(2);
    expect(health.body.data.last_sync_run.status).toBe('completed');

    const runs = await request(app)
      .get('/v1/integrations/gmail/sync-runs')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(runs.body.data.length).toBe(2);

    // Attachment retrieval: the rate confirmation PDF is a real PDF.
    const detail = await request(app)
      .get(`/v1/integrations/gmail/messages/${rateCon.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.attachments).toHaveLength(1);
    expect(detail.body.data.attachments[0].filename).toBe('RC-12345.pdf');
    const download = await request(app)
      .get(
        `/v1/integrations/gmail/messages/${rateCon.id}/attachments/${detail.body.data.attachments[0].id}`,
      )
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(download.status).toBe(200);
    const bytes = Buffer.from(download.body.data.content_base64, 'base64');
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');

    // Disconnect deletes credentials and flips the status.
    const disconnect = await request(app)
      .post('/v1/integrations/gmail/disconnect')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(disconnect.status).toBe(200);
    const creds = await query(`SELECT id FROM integration_credentials WHERE organization_id = $1`, [
      org.organization_id,
    ]);
    expect(creds).toHaveLength(0);
    const healthAfter = await request(app)
      .get('/v1/integrations/gmail/health')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(healthAfter.body.data.connected).toBe(false);
  });

  it('isolates synced email between tenants', async () => {
    const orgA = await registerOrg('mock-sync-a');
    const orgB = await registerOrg('mock-sync-b');
    await request(app)
      .post('/v1/integrations')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({ provider: 'gmail', configuration: { mode: 'mock' } });
    await request(app)
      .post('/v1/integrations/gmail/sync')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({});
    const other = await request(app)
      .get('/v1/integrations/gmail/messages')
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(other.status).toBe(200);
    expect(other.body.pagination.total).toBe(0);
  });

  it('rejects a duplicate integration for the same provider', async () => {
    const org = await registerOrg('mock-sync-dup');
    const first = await request(app)
      .post('/v1/integrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ provider: 'gmail', configuration: { mode: 'mock' } });
    expect(first.status).toBe(201);
    const second = await request(app)
      .post('/v1/integrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ provider: 'gmail', configuration: { mode: 'mock' } });
    expect(second.status).toBe(409);
  });

  it('sync without an integration returns 404', async () => {
    const org = await registerOrg('mock-sync-none');
    const res = await request(app)
      .post('/v1/integrations/gmail/sync')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(404);
  });
});

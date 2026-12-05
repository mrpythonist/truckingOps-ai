import { createHash, randomUUID } from 'node:crypto';
import { authenticator } from 'otplib';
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
    password: 'correct-horse-battery-staple-1',
    access_token: res.body.tokens.access_token,
    refresh_token: res.body.tokens.refresh_token,
  };
}

/**
 * A delivered load with a current rate confirmation (245000 + 15000 +
 * 10000 = 270000, 30-day terms, billing email set), ready to invoice.
 */
export async function seedDeliveredLoad(
  orgId: string,
): Promise<{ loadId: string; brokerId: string; customerId: string }> {
  const broker = await queryOne<{ id: string }>(
    `INSERT INTO brokers (organization_id, name, mc_number) VALUES ($1, 'ACME Freight Brokers LLC', 'MC-123456') RETURNING id`,
    [orgId],
  );
  const customer = await queryOne<{ id: string }>(
    `INSERT INTO customers (organization_id, name) VALUES ($1, 'Acme Distribution Inc') RETURNING id`,
    [orgId],
  );
  const load = await queryOne<{ id: string }>(
    `INSERT INTO loads
       (organization_id, broker_id, customer_id, load_number, status,
        line_haul_cents, fuel_surcharge_cents, accessorial_cents, total_rate_cents,
        currency, payment_terms_days, idempotency_key)
     VALUES ($1, $2, $3, $4, 'delivered', 245000, 15000, 10000, 270000, 'USD', 30, $5)
     RETURNING id`,
    [orgId, broker!.id, customer!.id, `LD-${randomUUID().slice(0, 8)}`, `load-${randomUUID()}`],
  );
  await query(
    `INSERT INTO rate_confirmations
       (organization_id, load_id, broker_id, rate_con_number, line_haul_cents,
        fuel_surcharge_cents, accessorial_cents, total_rate_cents, currency,
        payment_terms_days, billing_email, version, is_current)
     VALUES ($1, $2, $3, 'RC-1001', 245000, 15000, 10000, 270000, 'USD', 30,
             'billing@acme-broker.example', 1, TRUE)`,
    [orgId, load!.id, broker!.id],
  );
  return { loadId: load!.id, brokerId: broker!.id, customerId: customer!.id };
}

/** A document matched to the load, with a classification row (for secondary types). */
export async function seedMatchedDoc(
  orgId: string,
  loadId: string,
  type: string,
  secondaryTypes: string[] = [],
): Promise<string> {
  const sha = createHash('sha256').update(randomUUID()).digest('hex');
  const doc = await queryOne<{ id: string }>(
    `INSERT INTO documents
       (organization_id, type, original_filename, storage_key, mime_type, size_bytes,
        sha256, source, load_id, malware_scan_status)
     VALUES ($1, $2, $3, $4, 'application/pdf', 1200, $5, 'upload', $6, 'clean')
     RETURNING id`,
    [orgId, type, `${type}.pdf`, `upload/${randomUUID()}/${type}.pdf`, sha, loadId],
  );
  await query(
    `INSERT INTO document_matches
       (organization_id, document_id, load_id, match_method, confidence)
     VALUES ($1, $2, $3, 'exact_load_number', 1.0)`,
    [orgId, doc!.id, loadId],
  );
  await query(
    `INSERT INTO document_classifications
       (organization_id, document_id, type, confidence, method, signals, scores, secondary_types)
     VALUES ($1, $2, $3, 0.95, 'rules', '[]'::jsonb, '{}'::jsonb, $4)`,
    [orgId, doc!.id, type, secondaryTypes],
  );
  return doc!.id;
}

/**
 * Create a draft invoice for a delivered load with a complete packet
 * (matched POD + BOL, rate verified, readiness ready) and return its id.
 */
export async function makeReadyInvoice(org: TestOrg, loadId: string): Promise<string> {
  await seedMatchedDoc(org.organization_id, loadId, 'pod');
  await seedMatchedDoc(org.organization_id, loadId, 'bol');
  const created = await request(app)
    .post('/v1/invoices')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ load_id: loadId });
  if (created.status !== 201)
    throw new Error(`invoice create failed: ${created.status} ${JSON.stringify(created.body)}`);
  const id = created.body.data.id as string;
  const verified = await request(app)
    .post(`/v1/invoices/${id}/rate-check`)
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
  if (verified.body.data.check.status !== 'match')
    throw new Error(`rate check did not match: ${JSON.stringify(verified.body)}`);
  const ready = await request(app)
    .post(`/v1/invoices/${id}/readiness`)
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
  if (ready.body.data.readiness.status !== 'ready')
    throw new Error(`readiness not ready: ${JSON.stringify(ready.body)}`);
  return id;
}

/** Enable TOTP MFA for a user and return a fresh token (totp_enabled). */
export async function loginWithMfa(
  token: string,
  email: string,
  password: string,
): Promise<string> {
  const setup = await request(app)
    .post('/v1/auth/mfa/setup')
    .set('Authorization', `Bearer ${token}`);
  if (setup.status !== 200)
    throw new Error(`MFA setup failed: ${setup.status} ${JSON.stringify(setup.body)}`);
  const enable = await request(app)
    .post('/v1/auth/mfa/enable')
    .set('Authorization', `Bearer ${token}`)
    .send({ code: authenticator.generate(setup.body.secret as string) });
  if (enable.status !== 200)
    throw new Error(`MFA enable failed: ${enable.status} ${JSON.stringify(enable.body)}`);
  const login = await request(app)
    .post('/v1/auth/login')
    .send({
      email,
      password,
      totp_code: authenticator.generate(setup.body.secret as string),
    });
  if (login.status !== 200)
    throw new Error(`MFA login failed: ${login.status} ${JSON.stringify(login.body)}`);
  return login.body.tokens.access_token as string;
}

/**
 * MFA login, retried once: the TOTP code is windowed (30 s), so a
 * window flip between the enable code and the login code fails the
 * login with 401. Retrying once lands in the new window.
 */
export async function loginWithMfaOnce(
  token: string,
  email: string,
  password: string,
): Promise<string> {
  try {
    return await loginWithMfa(token, email, password);
  } catch {
    return loginWithMfa(token, email, password);
  }
}

/** Decide the pending invoice_draft approval for an invoice via the approval center. */
export async function decideInvoiceApproval(
  mfaToken: string,
  invoiceId: string,
  decision: 'approved' | 'rejected' | 'edited',
  edits?: Record<string, unknown>,
) {
  const list = await request(app)
    .get('/v1/approvals?subject_type=invoice_draft&status=pending')
    .set('Authorization', `Bearer ${mfaToken}`);
  const approval = (list.body.data as Array<{ id: string; subject_id: string }>).find(
    (a) => a.subject_id === invoiceId,
  );
  if (!approval) throw new Error(`no pending invoice_draft approval for ${invoiceId}`);
  return request(app)
    .post(`/v1/approvals/${approval.id}/decide`)
    .set('Authorization', `Bearer ${mfaToken}`)
    .send(edits ? { decision, edits } : { decision });
}

/** Decide the pending invoice_submission approval for an invoice via the center. */
export async function decideSubmissionApproval(
  mfaToken: string,
  invoiceId: string,
  decision: 'approved' | 'rejected' | 'edited',
) {
  const list = await request(app)
    .get('/v1/approvals?subject_type=invoice_submission&status=pending')
    .set('Authorization', `Bearer ${mfaToken}`);
  const approval = (list.body.data as Array<{ id: string; subject_id: string }>).find(
    (a) => a.subject_id === invoiceId,
  );
  if (!approval) throw new Error(`no pending invoice_submission approval for ${invoiceId}`);
  return request(app)
    .post(`/v1/approvals/${approval.id}/decide`)
    .set('Authorization', `Bearer ${mfaToken}`)
    .send({ decision });
}

/**
 * An approved invoice (draft -> rate-checked -> ready -> approved via
 * the center). Returns the invoice id and an MFA-enabled owner token
 * for deciding later approvals.
 */
export async function makeApprovedInvoice(
  org: TestOrg,
  loadId?: string,
): Promise<{ invoiceId: string; mfaToken: string }> {
  const id = loadId ?? (await seedDeliveredLoad(org.organization_id)).loadId;
  const invoiceId = await makeReadyInvoice(org, id);
  const submitted = await request(app)
    .post(`/v1/invoices/${invoiceId}/submit-for-approval`)
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
  if (submitted.status !== 200)
    throw new Error(
      `submit-for-approval failed: ${submitted.status} ${JSON.stringify(submitted.body)}`,
    );
  const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
  const decided = await decideInvoiceApproval(mfaToken, invoiceId, 'approved');
  if (decided.status !== 200)
    throw new Error(`draft approval failed: ${decided.status} ${JSON.stringify(decided.body)}`);
  return { invoiceId, mfaToken };
}

/** Connect an org to the stub QuickBooks via authorize + callback (QBO test env must be set). */
export async function connectQbo(org: TestOrg): Promise<void> {
  const auth = await request(app)
    .post('/v1/accounting/quickbooks/authorize')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
  if (auth.status !== 200)
    throw new Error(`qbo authorize failed: ${auth.status} ${JSON.stringify(auth.body)}`);
  const callback = await request(app).get(
    `/v1/accounting/quickbooks/callback?code=stub-auth-code&state=${encodeURIComponent(auth.body.data.state as string)}&realmId=934145000001`,
  );
  if (callback.status !== 200)
    throw new Error(`qbo callback failed: ${callback.status} ${JSON.stringify(callback.body)}`);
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

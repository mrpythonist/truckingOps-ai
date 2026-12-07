import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  app,
  closeTestResources,
  connectQbo,
  decideInvoiceApproval,
  decideSubmissionApproval,
  loginWithMfaOnce,
  makeApprovedInvoice,
  makeReadyInvoice,
  registerOrg,
  seedDeliveredLoad,
  seedMatchedDoc,
  uniqueEmail,
} from './helpers';
import { clearQboTestEnv, setQboTestEnv, startQboStub, type QboStub } from './qboStub';
import { query, queryOne } from '../src/db';

/**
 * Invoice automation test battery (v0.6.6).
 *
 * End-to-end scenarios through the real API, one per checklist item:
 * incorrect rates, missing POD, duplicate invoices, accounting
 * synchronization, failed submissions, and financial approval
 * policies. Each scenario drives the whole pipeline (load -> draft
 * -> rate check -> readiness -> approval -> submission) and asserts
 * the gate that must hold, not just the happy path. The QuickBooks
 * channel runs against the shared stub server; email runs with
 * EMAIL_MODE=log.
 */

let qbo: QboStub;

beforeAll(async () => {
  qbo = await startQboStub();
  setQboTestEnv(qbo.base);
});

afterAll(async () => {
  await closeTestResources();
  qbo.close();
  clearQboTestEnv();
});

async function createClerk(org: {
  organization_id: string;
  access_token: string;
}): Promise<{ token: string; mfaToken: string; email: string }> {
  const email = uniqueEmail('clerk');
  const created = await request(app)
    .post('/v1/users')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({
      email,
      password: 'correct-horse-battery-staple-1',
      first_name: 'Clerk',
      last_name: 'Ar',
      role: 'Office/AR Clerk',
    });
  expect(created.status).toBe(201);
  const login = await request(app)
    .post('/v1/auth/login')
    .send({ email, password: 'correct-horse-battery-staple-1' });
  const token = login.body.tokens.access_token as string;
  const mfaToken = await loginWithMfaOnce(token, email, 'correct-horse-battery-staple-1');
  return { token, mfaToken, email };
}

describe('incorrect rates', () => {
  it('flags a wrong line haul, blocks approval, and unblocks after correction', async () => {
    const org = await registerOrg('auto-rates');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    // Line haul $10 too high (246000 vs the rate confirmation's 245000).
    const created = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        load_id: loadId,
        line_items: [
          { description: 'Line haul', category: 'line_haul', amount_cents: 246000 },
          { description: 'Fuel', category: 'fuel_surcharge', amount_cents: 15000 },
          { description: 'Accessorial', category: 'other', amount_cents: 10000 },
        ],
      });
    expect(created.status).toBe(201);
    const invoiceId = created.body.data.id as string;
    expect(created.body.data.total_cents).toBe(271000);
    const check = await request(app)
      .post(`/v1/invoices/${invoiceId}/rate-check`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(check.body.data.check.status).toBe('mismatch');
    expect(check.body.data.discrepancies.map((d: { type: string }) => d.type)).toContain(
      'line_haul_mismatch',
    );
    const blocked = await request(app)
      .post(`/v1/invoices/${invoiceId}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(blocked.status).toBe(409);
    // Correct the draft to the rate confirmation's figures.
    const edited = await request(app)
      .patch(`/v1/invoices/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        line_items: [
          { description: 'Line haul', category: 'line_haul', amount_cents: 245000 },
          { description: 'Fuel', category: 'fuel_surcharge', amount_cents: 15000 },
          { description: 'Accessorial', category: 'other', amount_cents: 10000 },
        ],
      });
    expect(edited.status).toBe(200);
    expect(edited.body.data.total_cents).toBe(270000);
    const recheck = await request(app)
      .post(`/v1/invoices/${invoiceId}/rate-check`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(recheck.body.data.check.status).toBe('match');
    const ready = await request(app)
      .post(`/v1/invoices/${invoiceId}/readiness`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(ready.body.data.readiness.status).toBe('ready');
    const allowed = await request(app)
      .post(`/v1/invoices/${invoiceId}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(allowed.status).toBe(200);
  });
});

describe('missing POD', () => {
  it('blocks approval without a POD and unblocks once the POD is matched', async () => {
    const org = await registerOrg('auto-pod');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const created = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId });
    expect(created.status).toBe(201);
    const invoiceId = created.body.data.id as string;
    await request(app)
      .post(`/v1/invoices/${invoiceId}/rate-check`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const readiness = await request(app)
      .post(`/v1/invoices/${invoiceId}/readiness`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(readiness.body.data.readiness.status).toBe('blocked');
    expect(readiness.body.data.gaps.map((g: { type: string }) => g.type)).toContain('missing_pod');
    const blocked = await request(app)
      .post(`/v1/invoices/${invoiceId}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(blocked.status).toBe(409);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    const recheck = await request(app)
      .post(`/v1/invoices/${invoiceId}/readiness`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(recheck.body.data.readiness.status).toBe('ready');
    const allowed = await request(app)
      .post(`/v1/invoices/${invoiceId}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(allowed.status).toBe(200);
  });
});

describe('duplicate invoices', () => {
  it('refuses a second active invoice for a load, then allows one after voiding', async () => {
    const org = await registerOrg('auto-dup');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const first = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId });
    expect(first.status).toBe(201);
    const second = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId });
    expect(second.status).toBe(409);
    const voided = await request(app)
      .post(`/v1/invoices/${first.body.data.id}/void`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Wrong figures, re-issue' });
    expect(voided.status).toBe(200);
    const load = await queryOne<{ status: string }>(`SELECT status FROM loads WHERE id = $1`, [
      loadId,
    ]);
    expect(load!.status).toBe('delivered');
    const third = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId });
    expect(third.status).toBe(201);
    expect(third.body.data.invoice_number).not.toBe(first.body.data.invoice_number);
  });
});

describe('accounting synchronization', () => {
  it('pushes an approved invoice to QuickBooks exactly once, end to end', async () => {
    const org = await registerOrg('auto-qbo');
    await connectQbo(org);
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    const requested = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'quickbooks' });
    expect(requested.status).toBe(201);
    const before = qbo.invoicePosts();
    const decided = await decideSubmissionApproval(mfaToken, invoiceId, 'approved');
    expect(decided.body.data.submission_execution.status).toBe('submitted');
    expect(qbo.invoicePosts()).toBe(before + 1);
    // The accounting endpoint now reports the same sync as a duplicate.
    const again = await request(app)
      .post(`/v1/accounting/quickbooks/sync/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(again.status).toBe(200);
    expect(again.body.data.duplicate).toBe(true);
    expect(qbo.invoicePosts()).toBe(before + 1);
    const runs = await query<{ status: string }>(
      `SELECT status FROM accounting_sync_runs WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(runs.length).toBe(1);
    expect(runs[0].status).toBe('succeeded');
  });
});

describe('failed submissions', () => {
  it('a provider failure at approval time is recorded and retried to success', async () => {
    const org = await registerOrg('auto-fail');
    await connectQbo(org);
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'quickbooks' });
    // Fail all three in-call attempts (fetchWithRetry retries 500s),
    // so the execution itself fails and the retry step can recover it.
    qbo.setFailInvoiceCount(3);
    const decided = await decideSubmissionApproval(mfaToken, invoiceId, 'approved');
    expect(decided.status).toBe(200);
    expect(decided.body.data.submission_execution.status).toBe('failed');
    const invoice = await queryOne<{ status: string }>(
      `SELECT status FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    expect(invoice!.status).toBe('approved');
    const submission = await queryOne<{ id: string; attempt_count: number }>(
      `SELECT id, attempt_count FROM invoice_submissions WHERE invoice_id = $1`,
      [invoiceId],
    );
    const attempts = await query<{ status: string }>(
      `SELECT status FROM invoice_submission_attempts WHERE submission_id = $1`,
      [submission!.id],
    );
    expect(attempts.map((a) => a.status)).toContain('failed');
    const retried = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions/${submission!.id}/retry`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(retried.status).toBe(200);
    expect(retried.body.data.attempt_count).toBe(2);
    const after = await queryOne<{ status: string }>(`SELECT status FROM invoices WHERE id = $1`, [
      invoiceId,
    ]);
    expect(after!.status).toBe('submitted');
  });
});

describe('financial approval policies', () => {
  it('a role policy is enforced at decision time and ignored when disabled', async () => {
    const org = await registerOrg('auto-policy');
    const clerk = await createClerk(org);
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    // Policy: invoice_submission approvals require the Office/AR Clerk role.
    const role = await queryOne<{ id: string }>(
      `SELECT id FROM roles WHERE organization_id IS NULL AND name = 'Office/AR Clerk'`,
    );
    const policy = await request(app)
      .post('/v1/approval-policies')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ subject_type: 'invoice_submission', required_role_id: role!.id });
    expect(policy.status).toBe(201);
    await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'manual', external_reference: 'REF-POLICY-1' });
    // The Owner holds approvals:decide and MFA, but not the required role.
    const ownerDecide = await decideSubmissionApproval(mfaToken, invoiceId, 'approved');
    expect(ownerDecide.status).toBe(403);
    expect(ownerDecide.body.error.message).toContain('Office/AR Clerk');
    const stillPending = await queryOne<{ status: string }>(
      `SELECT status FROM invoice_submissions WHERE invoice_id = $1`,
      [invoiceId],
    );
    expect(stillPending!.status).toBe('pending');
    // The clerk holds the required role: the same approval goes through.
    const clerkDecide = await decideSubmissionApproval(clerk.mfaToken, invoiceId, 'approved');
    expect(clerkDecide.status).toBe(200);
    expect(clerkDecide.body.data.submission_execution.status).toBe('submitted');
    // Disable the policy: the Owner may decide the next submission.
    const disabled = await request(app)
      .patch(`/v1/approval-policies/${policy.body.data.id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ enabled: false });
    expect(disabled.status).toBe(200);
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const secondId = await makeReadyInvoice(org, loadId);
    const submitted2 = await request(app)
      .post(`/v1/invoices/${secondId}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(submitted2.status).toBe(200);
    const mfa2 = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const approved2 = await decideInvoiceApproval(mfa2, secondId, 'approved');
    expect(approved2.status).toBe(200);
    await request(app)
      .post(`/v1/invoices/${secondId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'manual', external_reference: 'REF-POLICY-2' });
    const ownerDecide2 = await decideSubmissionApproval(mfa2, secondId, 'approved');
    expect(ownerDecide2.status).toBe(200);
  });
});

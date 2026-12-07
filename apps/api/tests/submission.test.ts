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
  uniqueEmail,
  type TestOrg,
} from './helpers';
import { clearQboTestEnv, setQboTestEnv, startQboStub, type QboStub } from './qboStub';
import { query, queryOne } from '../src/db';

/**
 * Invoice submission tests (v0.6.5).
 *
 * An approved invoice leaves the platform only through an authorized
 * channel, and only after a human approves the submission in the
 * approval center with MFA step-up. The QuickBooks channel runs
 * against the shared stub QuickBooks server; the email channel runs
 * with EMAIL_MODE=log, so it is recorded as logged, never sent.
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

/** Connect an org to the stub QuickBooks via authorize + callback. */
async function connectQbo(org: TestOrg): Promise<void> {
  const auth = await request(app)
    .post('/v1/accounting/quickbooks/authorize')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
  expect(auth.status).toBe(200);
  const callback = await request(app).get(
    `/v1/accounting/quickbooks/callback?code=stub-auth-code&state=${encodeURIComponent(auth.body.data.state as string)}&realmId=934145000001`,
  );
  expect(callback.status).toBe(200);
}

/** An approved invoice (draft -> rate-checked -> ready -> approved via the center). */
async function makeApprovedInvoice(
  org: TestOrg,
  loadId?: string,
): Promise<{ invoiceId: string; mfaToken: string }> {
  const id = loadId ?? (await seedDeliveredLoad(org.organization_id)).loadId;
  const invoiceId = await makeReadyInvoice(org, id);
  const submitted = await request(app)
    .post(`/v1/invoices/${invoiceId}/submit-for-approval`)
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
  expect(submitted.status).toBe(200);
  const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
  const decided = await decideInvoiceApproval(mfaToken, invoiceId, 'approved');
  expect(decided.status).toBe(200);
  return { invoiceId, mfaToken };
}

/** Decide the pending invoice_submission approval for an invoice via the center. */
async function decideSubmissionApproval(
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

async function approveSubmission(mfaToken: string, invoiceId: string) {
  return decideSubmissionApproval(mfaToken, invoiceId, 'approved');
}

describe('submission requests', () => {
  it('refuses a submission for a draft invoice', async () => {
    const org = await registerOrg('sub-draft');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const invoiceId = await makeReadyInvoice(org, loadId);
    const res = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'manual', external_reference: 'REF-1' });
    expect(res.status).toBe(409);
  });

  it('refuses a QuickBooks submission with no connection', async () => {
    const org = await registerOrg('sub-noconn');
    const { invoiceId } = await makeApprovedInvoice(org);
    const res = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'quickbooks' });
    expect(res.status).toBe(409);
  });

  it('refuses a second live submission through the same channel', async () => {
    const org = await registerOrg('sub-dup');
    const { invoiceId } = await makeApprovedInvoice(org);
    const first = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'manual', external_reference: 'REF-1' });
    expect(first.status).toBe(201);
    expect(first.body.data.submission.status).toBe('pending');
    expect(first.body.data.approval_id).toBeDefined();
    const second = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'manual', external_reference: 'REF-2' });
    expect(second.status).toBe(409);
  });

  it('a Dispatcher cannot request a submission', async () => {
    const org = await registerOrg('sub-dispatcher');
    const { invoiceId } = await makeApprovedInvoice(org);
    const created = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        email: uniqueEmail('dispatcher'),
        password: 'correct-horse-battery-staple-1',
        first_name: 'Dispatch',
        last_name: 'Er',
        role: 'Dispatcher',
      });
    expect(created.status).toBe(201);
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: created.body.user.email, password: 'correct-horse-battery-staple-1' });
    const res = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${login.body.tokens.access_token}`)
      .send({ channel: 'manual', external_reference: 'REF-1' });
    expect(res.status).toBe(403);
  });
});

describe('quickbooks submissions', () => {
  it('executes on approval: QuickBooks invoice created, invoice submitted', async () => {
    const org = await registerOrg('sub-qbo');
    await connectQbo(org);
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    const requested = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'quickbooks' });
    expect(requested.status).toBe(201);
    const before = qbo.invoicePosts();
    const decided = await approveSubmission(mfaToken, invoiceId);
    expect(decided.status).toBe(200);
    expect(decided.body.data.submission_execution.status).toBe('submitted');
    expect(decided.body.data.submission_execution.transport).toBe('qbo');
    expect(qbo.invoicePosts()).toBe(before + 1);
    const invoice = await queryOne<{
      status: string;
      submitted_via: string | null;
      external_invoice_id: string | null;
    }>(`SELECT status, submitted_via, external_invoice_id FROM invoices WHERE id = $1`, [
      invoiceId,
    ]);
    expect(invoice!.status).toBe('submitted');
    expect(invoice!.submitted_via).toBe('quickbooks');
    expect(invoice!.external_invoice_id).toBe(
      decided.body.data.submission_execution.external_reference,
    );
    const submission = await queryOne<{ status: string; transport: string | null }>(
      `SELECT status, transport FROM invoice_submissions WHERE invoice_id = $1 AND channel = 'quickbooks'`,
      [invoiceId],
    );
    expect(submission!.status).toBe('submitted');
    expect(submission!.transport).toBe('qbo');
  });

  it('a failed QuickBooks execution leaves the invoice approved and retries cleanly', async () => {
    const org = await registerOrg('sub-qbo-fail');
    await connectQbo(org);
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'quickbooks' });
    // Fail all three in-call attempts (fetchWithRetry retries 500s),
    // so the execution itself fails and the retry step can recover it.
    qbo.setFailInvoiceCount(3);
    const decided = await approveSubmission(mfaToken, invoiceId);
    expect(decided.status).toBe(200);
    expect(decided.body.data.submission_execution.status).toBe('failed');
    const invoice = await queryOne<{ status: string }>(
      `SELECT status FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    expect(invoice!.status).toBe('approved');
    const submission = await queryOne<{ id: string; status: string; attempt_count: number }>(
      `SELECT id, status, attempt_count FROM invoice_submissions WHERE invoice_id = $1`,
      [invoiceId],
    );
    expect(submission!.status).toBe('failed');
    const retried = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions/${submission!.id}/retry`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(retried.status).toBe(200);
    expect(retried.body.data.status).toBe('submitted');
    expect(retried.body.data.attempt_count).toBe(2);
    const after = await queryOne<{ status: string }>(`SELECT status FROM invoices WHERE id = $1`, [
      invoiceId,
    ]);
    expect(after!.status).toBe('submitted');
  });

  it('an edited decision is refused for a submission approval', async () => {
    const org = await registerOrg('sub-qbo-edited');
    await connectQbo(org);
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'quickbooks' });
    const decided = await decideSubmissionApproval(mfaToken, invoiceId, 'edited');
    expect(decided.status).toBe(400);
  });

  it('a rejection marks the submission rejected and opens an exception', async () => {
    const org = await registerOrg('sub-qbo-reject');
    await connectQbo(org);
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'quickbooks' });
    const decided = await decideSubmissionApproval(mfaToken, invoiceId, 'rejected');
    expect(decided.status).toBe(200);
    expect(decided.body.data.exception_id).toBeDefined();
    const submission = await queryOne<{ status: string }>(
      `SELECT status FROM invoice_submissions WHERE invoice_id = $1`,
      [invoiceId],
    );
    expect(submission!.status).toBe('rejected');
    const invoice = await queryOne<{ status: string }>(
      `SELECT status FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    expect(invoice!.status).toBe('approved');
  });

  it('a decision without MFA is refused', async () => {
    const org = await registerOrg('sub-qbo-nomfa');
    await connectQbo(org);
    const { invoiceId } = await makeApprovedInvoice(org);
    await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'quickbooks' });
    // A second user in the same org (Office/AR Clerk) who never
    // enabled MFA: they hold approvals:decide but not the step-up.
    const created = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        email: uniqueEmail('clerk-nomfa'),
        password: 'correct-horse-battery-staple-1',
        first_name: 'Clerk',
        last_name: 'NoMfa',
        role: 'Office/AR Clerk',
      });
    expect(created.status).toBe(201);
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: created.body.user.email, password: 'correct-horse-battery-staple-1' });
    const list = await request(app)
      .get('/v1/approvals?subject_type=invoice_submission&status=pending')
      .set('Authorization', `Bearer ${login.body.tokens.access_token}`);
    const approval = (list.body.data as Array<{ id: string }>)[0];
    const decided = await request(app)
      .post(`/v1/approvals/${approval.id}/decide`)
      .set('Authorization', `Bearer ${login.body.tokens.access_token}`)
      .send({ decision: 'approved' });
    expect(decided.status).toBe(403);
  });
});

describe('email submissions', () => {
  it('refuses email submission with no billing email anywhere', async () => {
    const org = await registerOrg('sub-email-noaddr');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE rate_confirmations SET billing_email = NULL WHERE load_id = $1`, [loadId]);
    await query(
      `UPDATE brokers SET billing_email = NULL, email = NULL WHERE organization_id = $1`,
      [org.organization_id],
    );
    await query(
      `UPDATE customers SET billing_email = NULL, email = NULL WHERE organization_id = $1`,
      [org.organization_id],
    );
    const { invoiceId } = await makeApprovedInvoice(org, loadId);
    const res = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'email' });
    expect(res.status).toBe(409);
  });

  it('logs the email (never sends); the submission record is the truth about delivery', async () => {
    const org = await registerOrg('sub-email-log');
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    const requested = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'email' });
    expect(requested.status).toBe(201);
    expect(requested.body.data.submission.recipient).toBe('billing@acme-broker.example');
    const decided = await approveSubmission(mfaToken, invoiceId);
    expect(decided.status).toBe(200);
    expect(decided.body.data.submission_execution.status).toBe('submitted');
    expect(decided.body.data.submission_execution.transport).toBe('log');
    const invoice = await queryOne<{ status: string; submitted_via: string | null }>(
      `SELECT status, submitted_via FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    // Handed to the email channel (submitted), but the attempt detail
    // says logged-not-sent: approval is not delivery.
    expect(invoice!.status).toBe('submitted');
    expect(invoice!.submitted_via).toBe('email');
    const submission = await queryOne<{ id: string; status: string }>(
      `SELECT id, status FROM invoice_submissions WHERE invoice_id = $1 AND channel = 'email'`,
      [invoiceId],
    );
    expect(submission!.status).toBe('submitted');
    const attempts = await query<{ detail: Record<string, unknown> }>(
      `SELECT detail FROM invoice_submission_attempts WHERE submission_id = $1`,
      [submission!.id],
    );
    expect(attempts[0].detail.delivery).toBe('logged-not-sent');
    const sent = await request(app)
      .post(`/v1/invoices/${invoiceId}/mark-sent`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Broker confirmed receipt by phone' });
    expect(sent.status).toBe(200);
    expect(sent.body.data.status).toBe('sent');
    const closed = await queryOne<{ status: string }>(
      `SELECT status FROM invoice_submissions WHERE id = $1`,
      [submission!.id],
    );
    expect(closed!.status).toBe('accepted');
  });
});

describe('factoring and manual submissions', () => {
  it('factoring needs a factor and a reference; approval records them and submits', async () => {
    const org = await registerOrg('sub-factor');
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    const noFactor = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'factoring', external_reference: 'F-1' });
    expect(noFactor.status).toBe(400);
    const noRef = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'factoring', factor: 'FastPay Factoring' });
    expect(noRef.status).toBe(400);
    const requested = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        channel: 'factoring',
        factor: 'FastPay Factoring',
        external_reference: 'FP-2026-118',
      });
    expect(requested.status).toBe(201);
    const decided = await approveSubmission(mfaToken, invoiceId);
    expect(decided.body.data.submission_execution.status).toBe('submitted');
    const invoice = await queryOne<{
      status: string;
      submitted_via: string | null;
      factor_id: string | null;
    }>(`SELECT status, submitted_via, factor_id FROM invoices WHERE id = $1`, [invoiceId]);
    expect(invoice!.status).toBe('submitted');
    expect(invoice!.submitted_via).toBe('factoring');
    expect(invoice!.factor_id).toBe('FastPay Factoring');
  });

  it('manual submission records the outside reference and submits on approval', async () => {
    const org = await registerOrg('sub-manual');
    const { invoiceId, mfaToken } = await makeApprovedInvoice(org);
    const noRef = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'manual' });
    expect(noRef.status).toBe(400);
    const requested = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'manual', external_reference: 'Emailed by hand 2026-12-05' });
    expect(requested.status).toBe(201);
    const decided = await approveSubmission(mfaToken, invoiceId);
    expect(decided.body.data.submission_execution.status).toBe('submitted');
    const invoice = await queryOne<{ status: string; submitted_via: string | null }>(
      `SELECT status, submitted_via FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    expect(invoice!.status).toBe('submitted');
    expect(invoice!.submitted_via).toBe('manual');
  });

  it('cancelling a pending submission closes its approval', async () => {
    const org = await registerOrg('sub-cancel');
    const { invoiceId } = await makeApprovedInvoice(org);
    const requested = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'manual', external_reference: 'REF-9' });
    const submissionId = requested.body.data.submission.id as string;
    const cancelled = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions/${submissionId}/cancel`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');
    const approval = await queryOne<{ status: string }>(
      `SELECT status FROM approvals WHERE id = $1`,
      [requested.body.data.approval_id],
    );
    expect(approval!.status).toBe('rejected');
    const invoice = await queryOne<{ status: string }>(
      `SELECT status FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    expect(invoice!.status).toBe('approved');
  });
});

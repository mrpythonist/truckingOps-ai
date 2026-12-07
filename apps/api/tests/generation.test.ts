import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  app,
  closeTestResources,
  decideInvoiceApproval,
  loginWithMfaOnce,
  makeReadyInvoice,
  registerOrg,
  seedDeliveredLoad,
  seedMatchedDoc,
  type TestOrg,
} from './helpers';
import { query } from '../src/db';

let org: TestOrg;

/** pdftotext of a PDF buffer, or null when the binary is unavailable. */
function pdfText(pdf: Buffer): string | null {
  const dir = mkdtempSync(join(tmpdir(), 'truckingops-pdf-'));
  try {
    const path = join(dir, 'invoice.pdf');
    writeFileSync(path, pdf);
    return execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

beforeAll(async () => {
  org = await registerOrg('generation');
});

afterAll(async () => {
  await closeTestResources();
});

describe('invoice generation (v0.6.3)', () => {
  it('renders a printable PDF with the invoice number, totals and DRAFT marking', async () => {
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId });
    const id = created.body.data.id as string;
    const res = await request(app)
      .get(`/v1/invoices/${id}/pdf`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toContain('.pdf');
    const pdf = res.body as Buffer;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    // The writer uses uncompressed streams, so the text is visible in the raw PDF.
    const raw = pdf.toString('latin1');
    expect(raw).toContain(created.body.data.invoice_number);
    expect(raw).toContain('USD 2,700.00');
    expect(raw).toContain('DRAFT');
    const text = pdfText(pdf);
    if (text) {
      expect(text).toContain(created.body.data.invoice_number);
      expect(text).toContain('2,700.00');
    }
  });

  it('paginates long invoices (many line items -> multiple pages)', async () => {
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId });
    const id = created.body.data.id as string;
    const items = [
      { description: 'Line haul', category: 'line_haul', amount_cents: 245000 },
      ...Array.from({ length: 59 }, (_, i) => ({
        description: `Accessorial charge ${i + 1}`,
        category: 'other',
        amount_cents: 100,
      })),
    ];
    const patched = await request(app)
      .patch(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ line_items: items });
    expect(patched.status).toBe(200);
    const res = await request(app)
      .get(`/v1/invoices/${id}/pdf`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(Number(res.headers['x-invoice-pages'])).toBeGreaterThan(1);
    expect(res.body.toString('latin1')).toContain('Page 2 of');
  });

  it('refuses a PDF for a void invoice', async () => {
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId });
    const id = created.body.data.id as string;
    const voided = await request(app)
      .post(`/v1/invoices/${id}/void`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(voided.status).toBe(200);
    const res = await request(app)
      .get(`/v1/invoices/${id}/pdf`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(409);
  });

  it('selects the customer template over the org default', async () => {
    const { loadId, customerId } = await seedDeliveredLoad(org.organization_id);
    const created = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId });
    const id = created.body.data.id as string;
    const createdDefault = await request(app)
      .post('/v1/invoices/templates')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        name: 'Org default',
        is_default: true,
        footer_text: 'DEFAULT-FOOTER-UNIQUE',
      });
    expect(createdDefault.status).toBe(201);
    const createdCustomer = await request(app)
      .post('/v1/invoices/templates')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        customer_id: customerId,
        name: 'Acme template',
        footer_text: 'CUSTOMER-FOOTER-UNIQUE',
      });
    expect(createdCustomer.status).toBe(201);
    const res = await request(app)
      .get(`/v1/invoices/${id}/pdf`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.headers['x-invoice-template']).toBe('Acme template');
    const raw = res.body.toString('latin1');
    expect(raw).toContain('CUSTOMER-FOOTER-UNIQUE');
    expect(raw).not.toContain('DEFAULT-FOOTER-UNIQUE');

    const duplicate = await request(app)
      .post('/v1/invoices/templates')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ customer_id: customerId, name: 'Second Acme template' });
    expect(duplicate.status).toBe(409);
    const unknownCustomer = await request(app)
      .post('/v1/invoices/templates')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ customer_id: '00000000-0000-0000-0000-000000000000', name: 'Nope' });
    expect(unknownCustomer.status).toBe(404);
  });

  it('gates submit-for-approval: no rate check, then unreadiness, then passes', async () => {
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId });
    const id = created.body.data.id as string;

    const noCheck = await request(app)
      .post(`/v1/invoices/${id}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(noCheck.status).toBe(409);
    expect(noCheck.body.error.message).toContain('rate verification');

    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const checked = await request(app)
      .post(`/v1/invoices/${id}/rate-check`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(checked.body.data.check.status).toBe('match');
    // Readiness has not been run yet: submission is blocked until it is.
    const notReady = await request(app)
      .post(`/v1/invoices/${id}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(notReady.status).toBe(409);
    expect(notReady.body.error.message).toContain('readiness');

    await request(app)
      .post(`/v1/invoices/${id}/readiness`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const submitted = await request(app)
      .post(`/v1/invoices/${id}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(submitted.status).toBe(200);
    expect(submitted.body.data.status).toBe('pending_approval');
    expect(typeof submitted.body.data.approval_id).toBe('string');
    const approval = await query(
      `SELECT subject_type, requested_by, payload FROM approvals WHERE id = $1`,
      [submitted.body.data.approval_id],
    );
    expect(approval[0].subject_type).toBe('invoice_draft');
    expect(approval[0].requested_by).toBe(org.email);
    expect(approval[0].payload.rate_check.status).toBe('match');
    expect(approval[0].payload.readiness.status).toBe('ready');
  });

  it('blocks submit-for-approval while a rate discrepancy is open', async () => {
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ load_id: loadId });
    const id = created.body.data.id as string;
    const patched = await request(app)
      .patch(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        line_items: [{ description: 'Line haul', category: 'line_haul', amount_cents: 240000 }],
      });
    expect(patched.status).toBe(200);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const checked = await request(app)
      .post(`/v1/invoices/${id}/rate-check`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(checked.body.data.check.status).toBe('mismatch');
    const blocked = await request(app)
      .post(`/v1/invoices/${id}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toContain('line_haul_mismatch');
  });

  it('approves through the approval center with MFA and rejects with an exception', async () => {
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const approvedId = await makeReadyInvoice(
      org,
      (await seedDeliveredLoad(org.organization_id)).loadId,
    );
    const submitted = await request(app)
      .post(`/v1/invoices/${approvedId}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(submitted.status).toBe(200);
    const decided = await decideInvoiceApproval(mfaToken, approvedId, 'approved');
    expect(decided.status).toBe(200);
    const detail = await request(app)
      .get(`/v1/invoices/${approvedId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(detail.body.data.status).toBe('approved');

    const rejectedId = await makeReadyInvoice(
      org,
      (await seedDeliveredLoad(org.organization_id)).loadId,
    );
    await request(app)
      .post(`/v1/invoices/${rejectedId}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const rejected = await decideInvoiceApproval(mfaToken, rejectedId, 'rejected');
    expect(rejected.status).toBe(200);
    const detail2 = await request(app)
      .get(`/v1/invoices/${rejectedId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(detail2.body.data.status).toBe('pending_approval');
    const exceptions = await query(`SELECT status FROM exceptions WHERE invoice_id = $1`, [
      rejectedId,
    ]);
    expect(exceptions[0].status).toBe('open');
    // The office returns it to draft and can then edit it.
    const returned = await request(app)
      .post(`/v1/invoices/${rejectedId}/return-to-draft`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(returned.status).toBe(200);
    expect(returned.body.data.status).toBe('draft');
  });

  it('refuses an edited decision on an invoice approval', async () => {
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const invoiceId = await makeReadyInvoice(
      org,
      (await seedDeliveredLoad(org.organization_id)).loadId,
    );
    await request(app)
      .post(`/v1/invoices/${invoiceId}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const edited = await decideInvoiceApproval(mfaToken, invoiceId, 'edited', {
      total_cents: 100,
    });
    expect(edited.status).toBe(400);
    const detail = await request(app)
      .get(`/v1/invoices/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(detail.body.data.status).toBe('pending_approval');
  });

  it('refuses a direct approve and points at the approval center', async () => {
    const invoiceId = await makeReadyInvoice(
      org,
      (await seedDeliveredLoad(org.organization_id)).loadId,
    );
    const direct = await request(app)
      .post(`/v1/invoices/${invoiceId}/approve`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(direct.status).toBe(409);
    expect(direct.body.error.message).toContain('approval center');
  });

  it('refuses to decide an invoice approval without MFA step-up', async () => {
    const secondOrg = await registerOrg('generation2');
    const invoiceId = await makeReadyInvoice(
      secondOrg,
      (await seedDeliveredLoad(secondOrg.organization_id)).loadId,
    );
    await request(app)
      .post(`/v1/invoices/${invoiceId}/submit-for-approval`)
      .set('Authorization', `Bearer ${secondOrg.access_token}`)
      .send({});
    const decided = await decideInvoiceApproval(secondOrg.access_token, invoiceId, 'approved');
    expect(decided.status).toBe(403);
  });
});

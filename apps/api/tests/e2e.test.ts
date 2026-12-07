import { readFileSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import {
  app,
  closeTestResources,
  decideInvoiceApproval,
  decideSubmissionApproval,
  loginWithMfaOnce,
  makeReadyInvoice,
  registerOrg,
  seedDeliveredLoad,
  type TestOrg,
} from './helpers';

/**
 * End-to-end journey (v0.9.8): the whole load-to-invoice path through
 * the public API, in order, with one organization — register, fleet
 * and truck, delivered load, document upload + classification,
 * invoice draft, rate check, readiness, approval-center approval,
 * manual submission, submission approval, and the dashboard reading
 * the real data back. No step is mocked and no step is skipped: a
 * failure anywhere in the chain fails this test.
 *
 * The stub scanner is used (MALWARE_SCANNER=stub): without it the
 * upload scan reports 'unavailable', the document stays quarantined,
 * and the classify step returns 409. Set here, not inherited from
 * another file — vitest reuses workers across files, so relying on
 * another file's env assignment is order-dependent.
 */
process.env.MALWARE_SCANNER = 'stub';
describe('end-to-end: load to paid invoice', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('runs the full load-to-invoice journey', async () => {
    // 1. Register + sign in.
    const org: TestOrg = await registerOrg('e2e-journey');
    const me = await request(app)
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(org.email);

    // 2. Fleet + truck.
    const fleet = await request(app)
      .post('/v1/fleets')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: 'E2E Fleet' });
    expect(fleet.status).toBe(201);
    const truck = await request(app)
      .post('/v1/trucks')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        fleet_id: fleet.body.fleet.id,
        unit_number: 'E2E-101',
        make: 'Freightliner',
        year: 2022,
      });
    expect(truck.status).toBe(201);

    // 3. Delivered load with a current rate confirmation.
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const loads = await request(app)
      .get('/v1/loads')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(loads.status).toBe(200);
    expect(loads.body.pagination.total).toBe(1);
    expect(loads.body.data[0].status).toBe('delivered');

    // 4. Upload a document and classify it through the API.
    const fixture = readFileSync(
      path.join(__dirname, '..', '..', '..', 'tests', 'fixtures', 'bol-1.txt'),
      'utf8',
    );
    const uploaded = await request(app)
      .post('/v1/documents/upload')
      .set('Authorization', `Bearer ${org.access_token}`)
      .attach('file', Buffer.from(fixture, 'utf8'), {
        filename: 'bol-1.txt',
        contentType: 'text/plain',
      });
    expect(uploaded.status).toBe(201);
    const documentId = uploaded.body.data.id as string;
    const classified = await request(app)
      .post(`/v1/documents/${documentId}/classify`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(classified.status).toBe(200);
    expect(typeof classified.body.data.classification.type).toBe('string');
    expect(classified.body.data.classification.confidence).toBeGreaterThan(0);

    // 5. Invoice draft from the delivered load, rate-checked, ready.
    // makeReadyInvoice already verified the readiness endpoint reports
    // 'ready'; the invoice row itself stays 'draft' until approval.
    const invoiceId = await makeReadyInvoice(org, loadId);
    const invoice = await request(app)
      .get(`/v1/invoices/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(invoice.status).toBe(200);
    expect(invoice.body.data.status).toBe('draft');
    const readiness = await request(app)
      .post(`/v1/invoices/${invoiceId}/readiness`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(readiness.body.data.readiness.status).toBe('ready');

    // 6. Submit for approval, approve in the center (MFA step-up).
    const submitted = await request(app)
      .post(`/v1/invoices/${invoiceId}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(submitted.status).toBe(200);
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const decided = await decideInvoiceApproval(mfaToken, invoiceId, 'approved');
    expect(decided.status).toBe(200);
    const approved = await request(app)
      .get(`/v1/invoices/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(approved.body.data.status).toBe('approved');

    // 7. Manual submission, approved in the center, executed.
    const submission = await request(app)
      .post(`/v1/invoices/${invoiceId}/submissions`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ channel: 'manual', external_reference: 'E2E-REF-1' });
    expect(submission.status).toBe(201);
    const submissionDecided = await decideSubmissionApproval(mfaToken, invoiceId, 'approved');
    expect(submissionDecided.status).toBe(200);
    expect(submissionDecided.body.data.submission_execution.status).toBe('submitted');
    const final = await request(app)
      .get(`/v1/invoices/${invoiceId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(final.body.data.status).toBe('submitted');

    // 8. The dashboard reads the same real data back. The dashboard route
    // returns its payload unwrapped (no `data` envelope).
    const dashboard = await request(app)
      .get('/v1/dashboard')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(dashboard.status).toBe(200);
    // Exactly one load exists in this org; its status may have moved on
    // from 'delivered' once the invoice was submitted, so assert the total
    // rather than one status bucket.
    const byStatus = dashboard.body.loads_by_status as Record<string, number>;
    expect(Object.values(byStatus).reduce((a, b) => a + b, 0)).toBe(1);
    expect(
      (dashboard.body.recent_loads as Array<{ id: string }>).some((l) => l.id === loadId),
    ).toBe(true);

    // 9. The audit trail covers the journey. The feed carries the audit
    // action in `title` for kind 'audit' (there is no `action` field).
    const activity = await request(app)
      .get('/v1/activity?per_page=100')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(activity.status).toBe(200);
    const auditTitles = (
      activity.body.data as Array<{ kind: string; title: string }>
    )
      .filter((r) => r.kind === 'audit')
      .map((r) => r.title);
    expect(auditTitles).toContain('auth.login');
    expect(auditTitles).toContain('approval.decide');
  });
});

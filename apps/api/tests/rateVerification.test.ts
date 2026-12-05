import { createHash, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { query, queryOne } from '../src/db';

async function seedDeliveredLoad(
  orgId: string,
): Promise<{ loadId: string; rateConId: string }> {
  const broker = await queryOne<{ id: string }>(
    `INSERT INTO brokers (organization_id, name, mc_number) VALUES ($1, 'ACME Freight Brokers LLC', 'MC-123456') RETURNING id`,
    [orgId],
  );
  const load = await queryOne<{ id: string }>(
    `INSERT INTO loads
       (organization_id, broker_id, load_number, status,
        line_haul_cents, fuel_surcharge_cents, accessorial_cents, total_rate_cents,
        currency, payment_terms_days, idempotency_key)
     VALUES ($1, $2, $3, 'delivered', 245000, 15000, 10000, 270000, 'USD', 30, $4)
     RETURNING id`,
    [orgId, broker!.id, `LD-${randomUUID().slice(0, 8)}`, `load-${randomUUID()}`],
  );
  const rc = await queryOne<{ id: string }>(
    `INSERT INTO rate_confirmations
       (organization_id, load_id, broker_id, rate_con_number, line_haul_cents,
        fuel_surcharge_cents, accessorial_cents, total_rate_cents, currency,
        payment_terms_days, billing_email, version, is_current)
     VALUES ($1, $2, $3, 'RC-1001', 245000, 15000, 10000, 270000, 'USD', 30,
             'billing@acme-broker.example', 1, TRUE) RETURNING id`,
    [orgId, load!.id, broker!.id],
  );
  return { loadId: load!.id, rateConId: rc!.id };
}

async function createInvoice(org: TestOrg, loadId: string) {
  return request(app)
    .post('/v1/invoices')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ load_id: loadId });
}

const BASE_ITEMS = [
  { description: 'Line haul', category: 'line_haul', amount_cents: 245000 },
  { description: 'Fuel surcharge', category: 'fuel_surcharge', amount_cents: 15000 },
  { description: 'Accessorial charges', category: 'other', amount_cents: 10000 },
];

/** Attach a document matched to the load as proof for one line item. */
async function attachMatchedProof(
  orgId: string,
  loadId: string,
  invoiceId: string,
  itemDescription: string,
): Promise<string> {
  const sha = createHash('sha256').update(randomUUID()).digest('hex');
  const doc = await queryOne<{ id: string }>(
    `INSERT INTO documents
       (organization_id, type, original_filename, storage_key, mime_type, size_bytes,
        sha256, source, load_id, malware_scan_status)
     VALUES ($1, 'other', 'detention-approval.pdf', $2, 'application/pdf', 1200, $3,
             'upload', $4, 'clean') RETURNING id`,
    [orgId, `upload/${randomUUID()}/detention-approval.pdf`, sha, loadId],
  );
  await query(
    `INSERT INTO document_matches
       (organization_id, document_id, load_id, match_method, confidence)
     VALUES ($1, $2, $3, 'exact_load_number', 1.0)`,
    [orgId, doc!.id, loadId],
  );
  await query(
    `UPDATE invoice_line_items SET supporting_document_id = $1
     WHERE invoice_id = $2 AND organization_id = $3 AND description = $4`,
    [doc!.id, invoiceId, orgId, itemDescription],
  );
  return doc!.id;
}

async function verify(org: TestOrg, invoiceId: string) {
  return request(app)
    .post(`/v1/invoices/${invoiceId}/rate-check`)
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
}

describe('rate verification', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('matches an invoice built from its rate confirmation', async () => {
    const org = await registerOrg('rv-match');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const res = await verify(org, created.body.data.id);
    expect(res.status).toBe(201);
    expect(res.body.data.check.status).toBe('match');
    expect(res.body.data.check.rate_confirmation_version).toBe(1);
    expect(res.body.data.discrepancies).toEqual([]);
    const comp = res.body.data.check.comparison;
    expect(comp.line_haul).toEqual({ expected_cents: 245000, actual_cents: 245000 });
    expect(comp.total).toEqual({
      expected_cents: 270000,
      actual_cents: 270000,
      rate_confirmation_total_cents: 270000,
    });
  });

  it('flags line-haul and total mismatches with expected vs actual', async () => {
    const org = await registerOrg('rv-lh');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    const edited = await request(app)
      .patch(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        line_items: [
          { description: 'Line haul', category: 'line_haul', amount_cents: 240000 },
          { description: 'Fuel surcharge', category: 'fuel_surcharge', amount_cents: 15000 },
          { description: 'Accessorial charges', category: 'other', amount_cents: 10000 },
        ],
      });
    expect(edited.status).toBe(200);
    const res = await verify(org, id);
    expect(res.body.data.check.status).toBe('mismatch');
    const types = res.body.data.discrepancies.map((d: { type: string }) => d.type).sort();
    expect(types).toEqual(['line_haul_mismatch', 'total_mismatch']);
    const lh = res.body.data.discrepancies.find(
      (d: { type: string }) => d.type === 'line_haul_mismatch',
    );
    expect(lh.expected_cents).toBe(245000);
    expect(lh.actual_cents).toBe(240000);
    expect(lh.severity).toBe('error');
  });

  it('flags an extra charge without proof, and clears the warning once proven', async () => {
    const org = await registerOrg('rv-extra');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    await request(app)
      .patch(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        line_items: [
          ...BASE_ITEMS,
          { description: 'Detention (2h)', category: 'detention', amount_cents: 15000 },
        ],
      });
    const first = await verify(org, id);
    const firstTypes = first.body.data.discrepancies
      .map((d: { type: string }) => d.type)
      .sort();
    expect(firstTypes).toEqual([
      'accessorial_mismatch',
      'extra_charge_unverified',
      'total_mismatch',
    ]);
    // Prove the detention charge with a document matched to the load.
    await attachMatchedProof(org.organization_id, loadId, id, 'Detention (2h)');
    const second = await verify(org, id);
    const secondTypes = second.body.data.discrepancies
      .map((d: { type: string }) => d.type)
      .sort();
    // The evidence warning is gone; the money still differs from the rate con.
    expect(secondTypes).toEqual(['accessorial_mismatch', 'total_mismatch']);
    // The new check supersedes the old one.
    const history = await request(app)
      .get(`/v1/invoices/${id}/rate-checks`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(history.body.data).toHaveLength(2);
    expect(history.body.data.filter((c: { is_current: boolean }) => c.is_current)).toHaveLength(
      1,
    );
    expect(history.body.data[0].status).toBe('mismatch');
  });

  it('flags an unproven deduction, and accepts a proven one', async () => {
    const org = await registerOrg('rv-ded');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    await request(app)
      .patch(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        line_items: [
          ...BASE_ITEMS,
          { description: 'Late delivery deduction', category: 'other', amount_cents: -5000 },
        ],
      });
    const first = await verify(org, id);
    const firstTypes = first.body.data.discrepancies
      .map((d: { type: string }) => d.type)
      .sort();
    expect(firstTypes).toEqual(['deduction_unverified', 'total_mismatch']);
    await attachMatchedProof(
      org.organization_id,
      loadId,
      id,
      'Late delivery deduction',
    );
    const second = await verify(org, id);
    expect(second.body.data.check.status).toBe('match');
    expect(second.body.data.discrepancies).toEqual([]);
    // The proven deduction explains the lower total.
    expect(second.body.data.check.comparison.total).toEqual({
      expected_cents: 265000,
      actual_cents: 265000,
      rate_confirmation_total_cents: 270000,
    });
  });

  it('resolves and dismisses discrepancies, and refuses repeats and empty notes', async () => {
    const org = await registerOrg('rv-decide');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    await request(app)
      .patch(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        line_items: [
          { description: 'Line haul', category: 'line_haul', amount_cents: 240000 },
          { description: 'Fuel surcharge', category: 'fuel_surcharge', amount_cents: 15000 },
          { description: 'Accessorial charges', category: 'other', amount_cents: 10000 },
        ],
      });
    const checked = await verify(org, id);
    const [lh, total] = checked.body.data.discrepancies;
    const noNote = await request(app)
      .post(`/v1/invoices/${id}/rate-discrepancies/${lh.id}/resolve`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: '' });
    expect(noNote.status).toBe(400);
    const resolved = await request(app)
      .post(`/v1/invoices/${id}/rate-discrepancies/${lh.id}/resolve`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Broker confirmed the revised rate by phone; new rate con requested.' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe('resolved');
    const again = await request(app)
      .post(`/v1/invoices/${id}/rate-discrepancies/${lh.id}/resolve`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Again' });
    expect(again.status).toBe(409);
    const dismissed = await request(app)
      .post(`/v1/invoices/${id}/rate-discrepancies/${total.id}/dismiss`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Superseded by the line-haul correction.' });
    expect(dismissed.status).toBe(200);
    expect(dismissed.body.data.status).toBe('dismissed');
  });

  it('refuses verification when the load has no current rate confirmation', async () => {
    const org = await registerOrg('rv-norc');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    await query(
      `UPDATE rate_confirmations SET is_current = FALSE WHERE load_id = $1`,
      [loadId],
    );
    const res = await verify(org, id);
    expect(res.status).toBe(409);
  });

  it('keeps rate checks tenant-isolated', async () => {
    const orgA = await registerOrg('rv-tenant-a');
    const orgB = await registerOrg('rv-tenant-b');
    const { loadId } = await seedDeliveredLoad(orgA.organization_id);
    const created = await createInvoice(orgA, loadId);
    const id = created.body.data.id as string;
    await verify(orgA, id);
    const cross = await request(app)
      .get(`/v1/invoices/${id}/rate-check`)
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(cross.status).toBe(404);
    const crossPost = await request(app)
      .post(`/v1/invoices/${id}/rate-check`)
      .set('Authorization', `Bearer ${orgB.access_token}`)
      .send({});
    expect(crossPost.status).toBe(404);
  });
});

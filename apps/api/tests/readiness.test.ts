import { createHash, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { query, queryOne } from '../src/db';

async function seedDeliveredLoad(orgId: string): Promise<string> {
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
  await query(
    `INSERT INTO rate_confirmations
       (organization_id, load_id, broker_id, rate_con_number, line_haul_cents,
        fuel_surcharge_cents, accessorial_cents, total_rate_cents, currency,
        payment_terms_days, billing_email, version, is_current)
     VALUES ($1, $2, $3, 'RC-1001', 245000, 15000, 10000, 270000, 'USD', 30,
             'billing@acme-broker.example', 1, TRUE)`,
    [orgId, load!.id, broker!.id],
  );
  return load!.id;
}

/** A document matched to the load, with a classification row (for secondary types). */
async function seedMatchedDoc(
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

async function createInvoice(org: TestOrg, loadId: string, body: Record<string, unknown> = {}) {
  return request(app)
    .post('/v1/invoices')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ load_id: loadId, ...body });
}

async function checkReadiness(org: TestOrg, invoiceId: string) {
  return request(app)
    .post(`/v1/invoices/${invoiceId}/readiness`)
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
}

async function verifyRate(org: TestOrg, invoiceId: string) {
  return request(app)
    .post(`/v1/invoices/${invoiceId}/rate-check`)
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({});
}

describe('supporting document validation', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('is ready when the packet is complete and the rate matches', async () => {
    const org = await registerOrg('rd-ready');
    const loadId = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    const verified = await verifyRate(org, id);
    expect(verified.body.data.check.status).toBe('match');
    const res = await checkReadiness(org, id);
    expect(res.status).toBe(201);
    expect(res.body.data.readiness.status).toBe('ready');
    expect(res.body.data.gaps).toEqual([]);
    expect(res.body.data.readiness.checks.pod.satisfied).toBe(true);
    expect(res.body.data.readiness.checks.bol.satisfied).toBe(true);
    expect(res.body.data.readiness.checks.rate.verified).toBe(true);
  });

  it('blocks on a missing POD, missing BOL and an unverified rate', async () => {
    const org = await registerOrg('rd-missing');
    const loadId = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    const res = await checkReadiness(org, id);
    expect(res.body.data.readiness.status).toBe('blocked');
    const types = res.body.data.gaps.map((g: { type: string }) => g.type).sort();
    expect(types).toEqual(['missing_bol', 'missing_pod', 'rate_unverified']);
    expect(res.body.data.gaps.every((g: { severity: string }) => g.severity === 'error')).toBe(
      true,
    );
  });

  it('accepts a signed BOL as the POD', async () => {
    const org = await registerOrg('rd-bolpod');
    const loadId = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'bol', ['pod']);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    await verifyRate(org, id);
    const res = await checkReadiness(org, id);
    expect(res.body.data.readiness.status).toBe('ready');
    expect(res.body.data.readiness.checks.pod.document_ids).toHaveLength(1);
  });

  it('flags a claimed detention charge with no receipt, even after rate discrepancies are decided', async () => {
    const org = await registerOrg('rd-receipt');
    const loadId = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const created = await createInvoice(org, loadId, {
      line_items: [
        { description: 'Line haul', category: 'line_haul', amount_cents: 245000 },
        { description: 'Fuel surcharge', category: 'fuel_surcharge', amount_cents: 15000 },
        { description: 'Accessorial charges', category: 'other', amount_cents: 10000 },
        { description: 'Detention (2h)', category: 'detention', amount_cents: 15000 },
      ],
    });
    const id = created.body.data.id as string;
    const checked = await verifyRate(org, id);
    expect(checked.body.data.check.status).toBe('mismatch');
    // Decide every rate discrepancy: the rate is now human-accepted.
    for (const d of checked.body.data.discrepancies) {
      const decided = await request(app)
        .post(`/v1/invoices/${id}/rate-discrepancies/${d.id}/resolve`)
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({ note: 'Broker confirmed the detention by phone.' });
      expect(decided.status).toBe(200);
    }
    const res = await checkReadiness(org, id);
    expect(res.body.data.readiness.status).toBe('blocked');
    const types = res.body.data.gaps.map((g: { type: string }) => g.type);
    expect(types).toEqual(['missing_receipt']);
    expect(res.body.data.gaps[0].detail.description).toBe('Detention (2h)');
  });

  it('blocks until a rate check exists, then goes ready once it matches', async () => {
    const org = await registerOrg('rd-rate');
    const loadId = await seedDeliveredLoad(org.organization_id);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    const first = await checkReadiness(org, id);
    expect(first.body.data.gaps.map((g: { type: string }) => g.type)).toEqual(['rate_unverified']);
    await verifyRate(org, id);
    const second = await checkReadiness(org, id);
    expect(second.body.data.readiness.status).toBe('ready');
    const history = await request(app)
      .get(`/v1/invoices/${id}/readiness-checks`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(history.body.data).toHaveLength(2);
    expect(history.body.data.filter((r: { is_current: boolean }) => r.is_current)).toHaveLength(1);
  });

  it('resolves gaps with a note and refuses repeats; the snapshot stays blocked', async () => {
    const org = await registerOrg('rd-gaps');
    const loadId = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    const res = await checkReadiness(org, id);
    const podGap = res.body.data.gaps.find((g: { type: string }) => g.type === 'missing_pod');
    const resolved = await request(app)
      .post(`/v1/invoices/${id}/readiness-gaps/${podGap.id}/resolve`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Driver emailed the POD; will attach and re-run.' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe('resolved');
    const again = await request(app)
      .post(`/v1/invoices/${id}/readiness-gaps/${podGap.id}/resolve`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Again' });
    expect(again.status).toBe(409);
    // Resolving a gap does not rewrite the run: the latest run still says blocked.
    const latest = await request(app)
      .get(`/v1/invoices/${id}/readiness`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(latest.body.data.readiness.status).toBe('blocked');
  });

  it('keeps readiness tenant-isolated', async () => {
    const orgA = await registerOrg('rd-tenant-a');
    const orgB = await registerOrg('rd-tenant-b');
    const loadId = await seedDeliveredLoad(orgA.organization_id);
    const created = await createInvoice(orgA, loadId);
    const id = created.body.data.id as string;
    await checkReadiness(orgA, id);
    const cross = await request(app)
      .get(`/v1/invoices/${id}/readiness`)
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(cross.status).toBe(404);
  });
});

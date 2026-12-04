import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { queryOne } from '../src/db';
import { extractTextFromBuffer } from '../src/services/documentText';
import {
  extractRateConfirmation,
  type RateConfirmationFields,
} from '../src/services/rateConExtractor';

/**
 * Load-intake measurements (v0.4.5): field-level accuracy, processing
 * time, and cost on the synthetic fixture set. The thresholds below are
 * the measured values from `npm run measure:load-intake` (119/119 fields
 * correct, PDF median ~20 ms, OCR median ~1 s, $0 LLM cost) — they guard
 * against regressions, they are not aspirational targets.
 */

const FIXTURES_DIR = path.join(__dirname, '..', '..', '..', 'tests', 'fixtures');

const FIELDS: Array<keyof RateConfirmationFields> = [
  'broker_name',
  'load_number',
  'pickup_city',
  'pickup_state',
  'pickup_date',
  'delivery_city',
  'delivery_state',
  'delivery_date',
  'line_haul_cents',
  'fuel_surcharge_cents',
  'total_rate_cents',
  'commodity',
  'weight_lbs',
  'pieces',
  'equipment_type',
  'special_instructions',
  'payment_terms_days',
];

async function syncMock(org: TestOrg): Promise<void> {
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
}

describe('load-intake measurements', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('extracts every scored field correctly on all fixture PDFs', async () => {
    const expected = JSON.parse(
      readFileSync(path.join(FIXTURES_DIR, 'expected.json'), 'utf8'),
    ) as Record<string, Record<string, unknown>>;
    const pdfFixtures = [
      'rc-1',
      'rc-2',
      'rc-3-missing-fields',
      'rc-4-wrong-dates',
      'rc-5-same-load-different-broker',
      'rc-injection',
    ];
    let scored = 0;
    let correct = 0;
    for (const name of pdfFixtures) {
      const bytes = readFileSync(path.join(FIXTURES_DIR, `${name}.pdf`));
      const start = performance.now();
      const extracted = await extractTextFromBuffer('application/pdf', bytes);
      const result = extractRateConfirmation(extracted.normalizedText);
      const ms = performance.now() - start;
      expect(ms).toBeLessThan(5000);
      for (const field of FIELDS) {
        scored += 1;
        const got = (result.fields as unknown as Record<string, unknown>)[field] ?? null;
        if (got === (expected[name][field] ?? null)) correct += 1;
        else {
          // Report the mismatch plainly instead of hiding it in a count.
          throw new Error(
            `${name}.${field}: expected ${JSON.stringify(expected[name][field] ?? null)}, got ${JSON.stringify(got)}`,
          );
        }
      }
    }
    expect(correct).toBe(scored);
    expect(scored).toBe(102);
  });

  it('recovers every scored field from the rendered image via real OCR', async () => {
    const expected = JSON.parse(
      readFileSync(path.join(FIXTURES_DIR, 'expected.json'), 'utf8'),
    ) as Record<string, Record<string, unknown>>;
    const bytes = readFileSync(path.join(FIXTURES_DIR, 'rc-image.png'));
    const start = performance.now();
    const extracted = await extractTextFromBuffer('image/png', bytes);
    const result = extractRateConfirmation(extracted.normalizedText);
    const ms = performance.now() - start;
    expect(extracted.method).toBe('ocr');
    expect(ms).toBeLessThan(15000);
    for (const field of FIELDS) {
      const got = (result.fields as unknown as Record<string, unknown>)[field] ?? null;
      expect(got, `rc-image.${field}`).toBe(expected['rc-2'][field] ?? null);
    }
  });

  it('processes a load end to end for $0 of LLM spend (deterministic extractor)', async () => {
    const org = await registerOrg('measure-cost');
    await syncMock(org);
    const message = await queryOne<{ id: string }>(
      `SELECT id FROM email_messages WHERE organization_id = $1 AND provider_message_id = 'mock-msg-1'`,
      [org.organization_id],
    );
    const start = performance.now();
    const res = await request(app)
      .post(`/v1/load-intake/process/${message!.id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const ms = performance.now() - start;
    expect(res.status).toBe(200);
    expect(res.body.data.attachments[0].outcome).toBe('draft_created');
    expect(ms).toBeLessThan(15000);
    const execution = await queryOne<{
      tokens_in: number;
      tokens_out: number;
      estimated_cost_cents: number;
    }>(
      `SELECT tokens_in, tokens_out, estimated_cost_cents FROM agent_executions
       WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [org.organization_id],
    );
    expect(execution!.tokens_in).toBe(0);
    expect(execution!.tokens_out).toBe(0);
    expect(execution!.estimated_cost_cents).toBe(0);
  });
});

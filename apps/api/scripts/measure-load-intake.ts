/**
 * Measure load-intake extraction accuracy, processing time, and cost on
 * the synthetic fixture set (v0.4.5).
 *
 * Reads tests/fixtures/expected.json, runs the real text extraction
 * (pdftotext / tesseract) + deterministic rules extractor over each
 * fixture PDF/PNG, compares every field with the expected value, and
 * times each stage. No database, no network, no LLM: the extractor is
 * deterministic, so LLM cost is $0 by construction (tokens 0).
 *
 * Run: npm run measure:load-intake --workspace=@truckingops/api
 * Writes: docs/load-intake-measurements.json (machine-readable results)
 * Prints: a Markdown summary for docs/LOAD_INTAKE_MEASUREMENTS.md
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extractTextFromBuffer } from '../src/services/documentText';
import {
  extractRateConfirmation,
  type RateConfirmationFields,
} from '../src/services/rateConExtractor';

const FIXTURES_DIR = path.join(__dirname, '..', '..', '..', 'tests', 'fixtures');
const OUT_PATH = path.join(__dirname, '..', '..', '..', 'docs', 'load-intake-measurements.json');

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

// expected.json also carries pickup_time / delivery_time / rate_con_number
// for some fixtures, but the v0.4.1 extractor does not emit those fields,
// so they are not scored here.
const PDF_FIXTURES: Array<{ name: string; file: string; mime: string }> = [
  { name: 'rc-1', file: 'rc-1.pdf', mime: 'application/pdf' },
  { name: 'rc-2', file: 'rc-2.pdf', mime: 'application/pdf' },
  { name: 'rc-3-missing-fields', file: 'rc-3-missing-fields.pdf', mime: 'application/pdf' },
  { name: 'rc-4-wrong-dates', file: 'rc-4-wrong-dates.pdf', mime: 'application/pdf' },
  {
    name: 'rc-5-same-load-different-broker',
    file: 'rc-5-same-load-different-broker.pdf',
    mime: 'application/pdf',
  },
  { name: 'rc-injection', file: 'rc-injection.pdf', mime: 'application/pdf' },
];

const OCR_FIXTURE = { name: 'rc-image', file: 'rc-image.png', mime: 'image/png', expected: 'rc-2' };

const RUNS = 5;

interface FixtureResult {
  fixture: string;
  method: string;
  fields_scored: number;
  fields_correct: number;
  field_accuracy: number;
  mismatches: Array<{ field: string; expected: unknown; got: unknown }>;
  overall_confidence: number;
  suspicious_content: boolean;
  extraction_ms: number[];
  rules_ms: number[];
  total_ms: number[];
  mean_total_ms: number;
  median_total_ms: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

async function measureOne(
  name: string,
  file: string,
  mime: string,
  expected: Record<string, unknown>,
): Promise<FixtureResult> {
  const bytes = readFileSync(path.join(FIXTURES_DIR, file));
  const extractionMs: number[] = [];
  const rulesMs: number[] = [];
  const totalMs: number[] = [];
  let fields: RateConfirmationFields | null = null;
  let method = '';
  let overallConfidence = 0;
  let suspicious = false;
  for (let i = 0; i < RUNS; i += 1) {
    const start = performance.now();
    const extracted = await extractTextFromBuffer(mime, bytes);
    const afterExtract = performance.now();
    const result = extractRateConfirmation(extracted.normalizedText);
    const end = performance.now();
    extractionMs.push(afterExtract - start);
    rulesMs.push(end - afterExtract);
    totalMs.push(end - start);
    fields = result.fields;
    method = extracted.method;
    overallConfidence = result.overall_confidence;
    suspicious = result.suspicious_content;
  }
  const mismatches: Array<{ field: string; expected: unknown; got: unknown }> = [];
  for (const field of FIELDS) {
    const got = (fields as unknown as Record<string, unknown>)[field] ?? null;
    const want = expected[field] ?? null;
    if (got !== want) mismatches.push({ field, expected: want, got });
  }
  return {
    fixture: name,
    method,
    fields_scored: FIELDS.length,
    fields_correct: FIELDS.length - mismatches.length,
    field_accuracy: (FIELDS.length - mismatches.length) / FIELDS.length,
    mismatches,
    overall_confidence: overallConfidence,
    suspicious_content: suspicious,
    extraction_ms: extractionMs.map((v) => Math.round(v * 10) / 10),
    rules_ms: rulesMs.map((v) => Math.round(v * 10) / 10),
    total_ms: totalMs.map((v) => Math.round(v * 10) / 10),
    mean_total_ms: Math.round(mean(totalMs) * 10) / 10,
    median_total_ms: Math.round(median(totalMs) * 10) / 10,
  };
}

async function main(): Promise<void> {
  const expected = JSON.parse(
    readFileSync(path.join(FIXTURES_DIR, 'expected.json'), 'utf8'),
  ) as Record<string, Record<string, unknown>>;
  const results: FixtureResult[] = [];
  for (const fixture of PDF_FIXTURES) {
    results.push(
      await measureOne(fixture.name, fixture.file, fixture.mime, expected[fixture.name]),
    );
  }
  results.push(
    await measureOne(
      OCR_FIXTURE.name,
      OCR_FIXTURE.file,
      OCR_FIXTURE.mime,
      expected[OCR_FIXTURE.expected],
    ),
  );

  const totalScored = results.reduce((a, r) => a + r.fields_scored, 0);
  const totalCorrect = results.reduce((a, r) => a + r.fields_correct, 0);
  const allTotals = results.flatMap((r) => r.total_ms);
  const report = {
    measured_at: new Date().toISOString(),
    runs_per_fixture: RUNS,
    extractor: 'deterministic rules-based (no LLM)',
    llm_cost_usd_per_load: 0,
    llm_tokens_per_load: 0,
    fixtures: results,
    summary: {
      fixtures_measured: results.length,
      fields_scored: totalScored,
      fields_correct: totalCorrect,
      field_accuracy: totalCorrect / totalScored,
      mean_total_ms: Math.round(mean(allTotals) * 10) / 10,
      median_total_ms: Math.round(median(allTotals) * 10) / 10,
      max_total_ms: Math.round(Math.max(...allTotals) * 10) / 10,
    },
  };
  writeFileSync(OUT_PATH, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`# Load-intake measurements (${report.measured_at})`);
  console.log('');
  console.log(`Extractor: deterministic rules-based — LLM cost $0.00/load, 0 tokens/load.`);
  console.log(`Runs per fixture: ${RUNS}. Fixtures: ${results.length}.`);
  console.log('');
  console.log('| Fixture | Method | Fields correct | Accuracy | Mean ms | Median ms |');
  console.log('| ------- | ------ | -------------- | -------- | ------- | --------- |');
  for (const r of results) {
    console.log(
      `| ${r.fixture} | ${r.method} | ${r.fields_correct}/${r.fields_scored} | ${(r.field_accuracy * 100).toFixed(1)}% | ${r.mean_total_ms} | ${r.median_total_ms} |`,
    );
  }
  console.log('');
  console.log(
    `Overall field accuracy: ${totalCorrect}/${totalScored} (${((totalCorrect / totalScored) * 100).toFixed(1)}%). ` +
      `Mean processing time: ${report.summary.mean_total_ms} ms; median ${report.summary.median_total_ms} ms; max ${report.summary.max_total_ms} ms.`,
  );
  for (const r of results) {
    if (r.mismatches.length > 0) {
      console.log('');
      console.log(`Mismatches in ${r.fixture}:`);
      for (const m of r.mismatches) {
        console.log(
          `- ${m.field}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.got)}`,
        );
      }
    }
  }
  console.log('');
  console.log(`Full JSON: ${OUT_PATH}`);
}

void main();

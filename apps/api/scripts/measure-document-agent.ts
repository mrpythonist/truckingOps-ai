/**
 * Measure document-agent classification + extraction accuracy, page
 * counts, processing time, and cost on the synthetic fixture set
 * (v0.5.5).
 *
 * Reads tests/fixtures/documents-expected.json, runs the real text
 * extraction (pdftotext / tesseract / PDF OCR fallback) + deterministic
 * rules classifier and extractors over each fixture file, and compares
 * classification, every expected field, validation outcome, and page
 * count with the expected values. No database, no network, no LLM: the
 * pipeline is deterministic, so LLM cost is $0 by construction
 * (tokens 0). Infrastructure cost (compute/storage) is not measured
 * here and is not claimed anywhere.
 *
 * Run: npm run measure:document-agent --workspace=@truckingops/api
 * Writes: docs/document-agent-measurements.json (machine-readable)
 * Prints: a Markdown summary for docs/DOCUMENT_AGENT_MEASUREMENTS.md
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { classifyDocumentText } from '../src/services/documentClassifier';
import {
  extractDocumentFields,
  validateDocumentExtraction,
  type ExtractableType,
} from '../src/services/documentExtractors';
import { extractTextFromBuffer, getPdfPageCount } from '../src/services/documentText';

const FIXTURES_DIR = path.join(__dirname, '..', '..', '..', 'tests', 'fixtures');
const OUT_PATH = path.join(__dirname, '..', '..', '..', 'docs', 'document-agent-measurements.json');

const RUNS = 5;

interface FixtureResult {
  fixture: string;
  file: string;
  method: string;
  classification_correct: boolean;
  classified_type: string;
  expected_type: string;
  secondary_correct: boolean | null;
  fields_scored: number;
  fields_correct: number;
  field_accuracy: number | null;
  mismatches: Array<{ field: string; expected: unknown; got: unknown }>;
  outcome_correct: boolean | null;
  validation_outcome: string | null;
  expected_outcome: string | null;
  pages_correct: boolean | null;
  page_count: number | null;
  expected_pages: number | null;
  overall_confidence: number | null;
  extraction_ms: number[];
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

function fixtureFile(name: string): { file: string; mime: string } | null {
  const pdf = path.join(FIXTURES_DIR, `${name}.pdf`);
  if (existsSync(pdf)) return { file: `${name}.pdf`, mime: 'application/pdf' };
  const png = path.join(FIXTURES_DIR, `${name}.png`);
  if (existsSync(png)) return { file: `${name}.png`, mime: 'image/png' };
  return null;
}

async function measureOne(name: string, expected: Record<string, unknown>): Promise<FixtureResult> {
  const found = fixtureFile(name);
  if (!found) throw new Error(`No fixture file for ${name}`);
  const bytes = readFileSync(path.join(FIXTURES_DIR, found.file));
  const extractionMs: number[] = [];
  const totalMs: number[] = [];
  let method = '';
  let classifiedType = '';
  let classificationCorrect = false;
  let secondaryCorrect: boolean | null = null;
  let fieldsScored = 0;
  let fieldsCorrect = 0;
  let mismatches: Array<{ field: string; expected: unknown; got: unknown }> = [];
  let validationOutcome: string | null = null;
  let outcomeCorrect: boolean | null = null;
  let pageCount: number | null = null;
  let pagesCorrect: boolean | null = null;
  let overallConfidence: number | null = null;

  const expectedExtraction = expected.expected_extraction as Record<string, unknown> | undefined;
  const expectedOutcome = (expected.expected_outcome as string | undefined) ?? null;
  const expectedPages = (expected.expected_pages as number | undefined) ?? null;

  for (let i = 0; i < RUNS; i += 1) {
    const start = performance.now();
    const extracted = await extractTextFromBuffer(found.mime, bytes);
    const afterExtract = performance.now();
    const classification = classifyDocumentText(extracted.normalizedText);
    method = extracted.method;
    classifiedType = classification.type;
    classificationCorrect = classification.type === expected.type;
    const expectedSecondary = expected.secondary as string[] | undefined;
    secondaryCorrect = expectedSecondary
      ? expectedSecondary.every((s) => classification.secondary_types.includes(s))
      : null;
    if (expectedExtraction) {
      const result = extractDocumentFields(
        classification.type as ExtractableType,
        extracted.normalizedText,
      );
      const validation = validateDocumentExtraction(
        classification.type as ExtractableType,
        result.fields as Record<string, unknown>,
      );
      validationOutcome = validation.outcome;
      outcomeCorrect = expectedOutcome === null ? null : validation.outcome === expectedOutcome;
      overallConfidence = result.overall_confidence;
      mismatches = [];
      for (const [field, want] of Object.entries(expectedExtraction)) {
        const got = (result.fields as Record<string, unknown>)[field] ?? null;
        if (got !== want) mismatches.push({ field, expected: want, got });
      }
      fieldsScored = Object.keys(expectedExtraction).length;
      fieldsCorrect = fieldsScored - mismatches.length;
    }
    pageCount = await getPdfPageCount(found.mime, bytes);
    pagesCorrect = expectedPages === null ? null : pageCount === expectedPages;
    const end = performance.now();
    extractionMs.push(afterExtract - start);
    totalMs.push(end - start);
  }

  return {
    fixture: name,
    file: found.file,
    method,
    classification_correct: classificationCorrect,
    classified_type: classifiedType,
    expected_type: expected.type as string,
    secondary_correct: secondaryCorrect,
    fields_scored: fieldsScored,
    fields_correct: fieldsCorrect,
    field_accuracy: fieldsScored === 0 ? null : fieldsCorrect / fieldsScored,
    mismatches,
    outcome_correct: outcomeCorrect,
    validation_outcome: validationOutcome,
    expected_outcome: expectedOutcome,
    pages_correct: pagesCorrect,
    page_count: pageCount,
    expected_pages: expectedPages,
    overall_confidence: overallConfidence,
    extraction_ms: extractionMs.map((v) => Math.round(v * 10) / 10),
    total_ms: totalMs.map((v) => Math.round(v * 10) / 10),
    mean_total_ms: Math.round(mean(totalMs) * 10) / 10,
    median_total_ms: Math.round(median(totalMs) * 10) / 10,
  };
}

async function main(): Promise<void> {
  const expected = JSON.parse(
    readFileSync(path.join(FIXTURES_DIR, 'documents-expected.json'), 'utf8'),
  ) as Record<string, Record<string, unknown>>;
  const results: FixtureResult[] = [];
  for (const name of Object.keys(expected).sort()) {
    results.push(await measureOne(name, expected[name]));
  }

  const classified = results.filter((r) => r.classification_correct).length;
  const withFields = results.filter((r) => r.fields_scored > 0);
  const totalScored = withFields.reduce((a, r) => a + r.fields_scored, 0);
  const totalCorrect = withFields.reduce((a, r) => a + r.fields_correct, 0);
  const withOutcome = results.filter((r) => r.outcome_correct !== null);
  const outcomesCorrect = withOutcome.filter((r) => r.outcome_correct).length;
  const withPages = results.filter((r) => r.pages_correct !== null);
  const pagesCorrect = withPages.filter((r) => r.pages_correct).length;
  const allTotals = results.flatMap((r) => r.total_ms);
  const report = {
    measured_at: new Date().toISOString(),
    runs_per_fixture: RUNS,
    extractor: 'deterministic rules-based (no LLM)',
    llm_cost_usd_per_document: 0,
    llm_tokens_per_document: 0,
    infra_cost_usd_per_document: null,
    infra_cost_note:
      'Infrastructure cost (compute/storage) was not measured in this run and is not claimed.',
    fixtures: results,
    summary: {
      fixtures_measured: results.length,
      classification_correct: classified,
      classification_accuracy: classified / results.length,
      fields_scored: totalScored,
      fields_correct: totalCorrect,
      field_accuracy: totalScored === 0 ? null : totalCorrect / totalScored,
      outcomes_scored: withOutcome.length,
      outcomes_correct: outcomesCorrect,
      outcome_accuracy: withOutcome.length === 0 ? null : outcomesCorrect / withOutcome.length,
      pages_scored: withPages.length,
      pages_correct: pagesCorrect,
      mean_total_ms: Math.round(mean(allTotals) * 10) / 10,
      median_total_ms: Math.round(median(allTotals) * 10) / 10,
      max_total_ms: Math.round(Math.max(...allTotals) * 10) / 10,
    },
  };
  writeFileSync(OUT_PATH, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`# Document-agent measurements (${report.measured_at})`);
  console.log('');
  console.log('Extractor: deterministic rules-based — LLM cost $0.00/document, 0 tokens/document.');
  console.log('Infrastructure cost was not measured in this run and is not claimed.');
  console.log(`Runs per fixture: ${RUNS}. Fixtures: ${results.length}.`);
  console.log('');
  console.log('| Fixture | Method | Classified | Fields correct | Outcome | Pages | Mean ms |');
  console.log('| ------- | ------ | ---------- | -------------- | ------- | ----- | ------- |');
  for (const r of results) {
    const fields =
      r.fields_scored === 0
        ? '—'
        : `${r.fields_correct}/${r.fields_scored} (${((r.field_accuracy ?? 0) * 100).toFixed(1)}%)`;
    console.log(
      `| ${r.fixture} | ${r.method} | ${r.classified_type}${r.classification_correct ? '' : ' ✗'} | ${fields} | ${r.validation_outcome ?? '—'}${r.outcome_correct === false ? ' ✗' : ''} | ${r.page_count ?? '—'}${r.pages_correct === false ? ' ✗' : ''} | ${r.mean_total_ms} |`,
    );
  }
  console.log('');
  console.log(
    `Classification: ${classified}/${results.length} (${((classified / results.length) * 100).toFixed(1)}%). ` +
      `Field accuracy: ${totalCorrect}/${totalScored} (${((totalCorrect / totalScored) * 100).toFixed(1)}%). ` +
      `Outcomes: ${outcomesCorrect}/${withOutcome.length}. ` +
      `Pages: ${pagesCorrect}/${withPages.length}. ` +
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
    if (!r.classification_correct) {
      console.log(
        `- ${r.fixture}: classified as ${r.classified_type}, expected ${r.expected_type}`,
      );
    }
    if (r.outcome_correct === false) {
      console.log(
        `- ${r.fixture}: validation outcome ${r.validation_outcome}, expected ${r.expected_outcome}`,
      );
    }
    if (r.pages_correct === false) {
      console.log(`- ${r.fixture}: page count ${r.page_count}, expected ${r.expected_pages}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

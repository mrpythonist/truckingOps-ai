# Load-Intake Measurements (v0.4.5)

Measured 2026-12-04 on this VM (PostgreSQL 16, Redis 7, tesseract 5.3.4)
with `npm run measure:load-intake --workspace=@truckingops/api`
(5 runs per fixture) and the pipeline tests in
`apps/api/tests/loadIntakeMeasurements.test.ts`. Machine-readable
results: `docs/load-intake-measurements.json`.

## Field-level accuracy

17 fields scored per fixture (broker, load number, pickup/delivery
city/state/date, line haul / fuel / total in cents, commodity, weight,
pieces, equipment, special instructions, payment terms).
`pickup_time`, `delivery_time`, and `rate_con_number` are extracted but
not scored: `expected.json` carries no expected values for them.

| Fixture | Method | Fields correct | Accuracy |
| ------- | ------ | -------------- | -------- |
| rc-1 (realistic, full) | PDF text | 17/17 | 100% |
| rc-2 (realistic, second layout) | PDF text | 17/17 | 100% |
| rc-3-missing-fields | PDF text | 17/17 | 100% |
| rc-4-wrong-dates | PDF text | 17/17 | 100% |
| rc-5-same-load-different-broker | PDF text | 17/17 | 100% |
| rc-injection (embedded instructions) | PDF text | 17/17 | 100% |
| rc-image (rc-2 rendered as PNG) | OCR (tesseract) | 17/17 | 100% |
| **Overall** | | **119/119** | **100%** |

Notes on what "100%" does and does not mean:

- The extractor finds every field that is present, and returns null for
  every field that is absent (rc-3 scores 17/17 because its missing
  fields are correctly null). Accuracy here is *extraction* accuracy
  against the fixture's own values, not validation: rc-4 extracts its
  (wrong) dates faithfully, and validation — not extraction — flags
  them as inconsistent.
- rc-injection also scores 17/17: the extractor reads the fields and
  separately flags `suspicious_content`. Extraction accuracy and the
  safety flag are independent; the pipeline blocks the draft on the
  flag regardless of accuracy.
- These are 7 synthetic documents from one generator, all in the two
  layouts the rules were written against. Real broker rate confirmations
  vary far more. 100% on this set is evidence the rules work on known
  layouts, not a claim about arbitrary broker PDFs. That claim would
  need a held-out set of real documents, which does not exist yet.

## Processing time

| Fixture | Method | Mean | Median |
| ------- | ------ | ---- | ------ |
| rc-1 | PDF text | 34.4 ms | 17.2 ms |
| rc-2 | PDF text | 20.6 ms | 16.2 ms |
| rc-3-missing-fields | PDF text | 25.0 ms | 15.6 ms |
| rc-4-wrong-dates | PDF text | 34.1 ms | 15.5 ms |
| rc-5-same-load-different-broker | PDF text | 31.2 ms | 27.9 ms |
| rc-injection | PDF text | 21.5 ms | 20.5 ms |
| rc-image | OCR | 1,108.2 ms | 998.5 ms |

- Overall (all fixtures, all runs): mean 182.1 ms, median 20.1 ms,
  max 1,541.9 ms. The mean is dominated by the single OCR fixture;
  text PDFs sit at ~16–34 ms (text extraction via `pdftotext` plus the
  rules pass — the rules pass itself is sub-millisecond; most of the
  time is process spawn).
- End-to-end pipeline (one `POST /v1/load-intake/process/:messageId`:
  HTTP + text extraction + rules + validation + database writes +
  approval + notifications) runs in under 1 second per message in the
  local API test suite on this VM. The measurement test guards this
  with a < 15 s assertion; no tighter production SLO is claimed until
  it is measured under real load.
- Timings are local-VM numbers (shared 1.5 vCPU). They will differ on
  other hardware and under concurrent load.

## Cost per processed load

- **LLM spend: $0.00 per load, 0 tokens per load.** The extractor is
  deterministic and rules-based; no LLM is configured or called. The
  pipeline records `tokens_in: 0`, `tokens_out: 0`,
  `estimated_cost_cents: 0` on every agent execution (asserted in
  `loadIntakeMeasurements.test.ts`).
- Infrastructure cost (compute, Postgres, Redis, storage) is **not
  measured** — this VM has no billing meter for it, and inventing a
  per-load infrastructure figure would be fabrication. What is known:
  one load costs one `pdftotext` (or one `tesseract`) process spawn,
  a handful of indexed queries, and a few small rows. No third-party
  API is called per load.

## Test battery (v0.4.5)

| Case | Where | Result |
| ---- | ----- | ------ |
| Realistic documents (rc-1, rc-2) | `loadIntakeMeasurements.test.ts`, `rateCon.test.ts` | 17/17 fields each; drafts created |
| Incorrect documents (rc-4 wrong dates) | `loadIntakeBattery.test.ts` | Drafted as `needs_review` with `inconsistent_dates` flagged; dates stored as extracted, never auto-corrected |
| Duplicate emails (mock-msg-3) | `loadIntakePipeline.test.ts` | `duplicate_skipped`, no draft |
| Duplicate load, different broker (rc-5) | `loadIntakeBattery.test.ts` | `revision_created`, version 2, one load |
| Missing fields (rc-3) | `loadIntakeBattery.test.ts` | Drafted as `needs_review`, missing fields null, `missing_information` issues in the payload |
| Unsupported attachment (zip) | `loadIntakePipeline.test.ts` | `unsupported_attachment`, no draft |
| Extraction failure (blank PDF) | `loadIntakeBattery.test.ts` | `extraction_failed`, no draft |
| Embedded instructions (rc-injection) | `loadIntakePipeline.test.ts` | `suspicious_content_blocked`, high-severity `compliance_flag` exception, no draft |
| Image document (rc-image.png) | `loadIntakeBattery.test.ts`, measurements test | Drafted via real OCR, 17/17 fields |

## Known gaps

- `pickup_time`, `delivery_time`, and `rate_con_number` are extracted
  but unscored: `expected.json` carries no expected values for them,
  so their accuracy is unmeasured. They are used for appointments
  (times) and stored on the rate-confirmation row (number).
- `needs_review` drafts are created for validation issues that are
  error-severity but not blocking (wrong dates, rate mismatch): the
  approver sees the issue and can reject or correct it. Only `invalid`
  (missing required field / schema-invalid) and suspicious content
  block drafting. That is a deliberate design choice, recorded here so
  it is not mistaken for an oversight.
- No held-out real-document set exists; accuracy on arbitrary broker
  PDFs is unmeasured.

## Pilot acceptance testing — BLOCKED (Aqib-only)

Pilot acceptance testing needs a real customer pilot running real
broker email through the pipeline. No pilot exists, so this checklist
item is **left unchecked** and recorded as BLOCKED, not complete. The
measurements above are on synthetic fixtures only and are not a
substitute for pilot acceptance.

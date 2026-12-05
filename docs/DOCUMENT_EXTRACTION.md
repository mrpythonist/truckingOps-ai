# Document Extraction (v0.5.2)

Deterministic, rules-based field extraction for classified trucking
documents. No LLM is called anywhere in this pipeline: every field comes
from a labelled pattern over the extracted text, with a per-field
confidence, and a value that cannot be parsed is left null and reported
missing — never guessed, never auto-corrected.

## What it extracts

| Type               | Fields                                                                                                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| rate_confirmation  | Reuses the v0.4.1 rate-con extractor (`rateConExtractor.ts`): broker, load number, pickup/delivery city/state/date/time, line haul / fuel surcharge / accessorial / total, commodity, weight, pieces, equipment, payment terms. |
| bol                | BOL number, shipper/consignee, load number, pickup/delivery city/state/date, commodity, weight, pieces, trailer, seal, freight charges, shipper signature present.                                                              |
| pod                | BOL number, load number, delivery city/state/date/time, receiver, signature present, condition, pieces received.                                                                                                                |
| invoice            | Invoice number/date, bill to, load number, amount due, line haul, fuel surcharge, payment terms, remit to.                                                                                                                      |
| lumper_receipt     | Receipt number, load number, amount, date, location, paid by.                                                                                                                                                                   |
| scale_ticket       | Ticket number, gross/tare/net weight, load number, date, weighmaster, location.                                                                                                                                                 |
| detention_approval | Load number, amount, waiting hours, approved by, date.                                                                                                                                                                          |

Shared helpers (money, dates, times, stops, suspicious content) live in
`services/extractionShared.ts`. The rate-confirmation extractor was
refactored in this version to use them, so the injection defence cannot
drift between document types.

## Validation

`validateDocumentExtraction` returns `valid`, `needs_review`, or
`invalid` (nothing usable extracted at all):

- Missing required fields are errors. Required per type: bol (BOL
  number, shipper, consignee, load, pickup/delivery dates); pod (load,
  delivery date, receiver); invoice (number, date, bill to, load,
  amount due); lumper (load, amount, date); scale (gross, tare, net,
  load, date); detention (load, amount, date).
- A POD without a signature is `needs_review` with a `missing_signature`
  issue. A missing signature is flagged, never treated as a confirmed
  delivery.
- A scale ticket whose weights do not reconcile (gross − tare ≠ net) is
  `needs_review` with a `weight_mismatch` issue. The stored net is never
  corrected.
- An invoice whose line haul + fuel surcharge ≠ amount due is
  `needs_review` with an `amount_mismatch` issue at warning severity
  (other charges may apply, so this does not block on its own).

## Pipeline and storage

- `extractDocument` (in `services/documentPipeline.ts`) classifies first
  when no classification exists, then extracts by the current type.
  Documents typed `unknown` or `other` cannot be extracted (409): a
  human types them first.
- Results are stored in `document_extractions` (migration 004) with
  `status` `validated` / `needs_review` / `rejected` and the full
  extraction payload (`fields`, `field_confidence`,
  `overall_confidence`, `suspicious_content`, `suspicious_matches`,
  `page_count`) in `extracted_data`. Suspicious content is always
  `rejected`, with the evidence stored.
- Page count comes from `pdfinfo` (poppler) for PDFs and is 1 for
  images/text. A multi-page BOL is extracted across all pages.
- The BullMQ job `document.process` now runs classify → extract
  (best-effort: unknown/other documents stop after classify and the job
  still succeeds). Extraction requires a clean malware scan, like every
  other pipeline step.

## Endpoints

- `POST /v1/documents/:id/extract` — run extraction (`documents:process`,
  idempotent).
- `GET /v1/documents/:id/extraction` — the latest extraction, or `null`.
- `GET /v1/documents/:id/extractions` — the extraction history.

## Python agent mirror

`apps/agents/document_agent/` mirrors the classifier, the bol/pod/invoice
extractors, and the rate-confirmation extractor (reusing
`load_intake.extractor`), in a LangGraph (`classify → extract → validate
→ review`) that ends `awaiting_review` / `needs_review`, and `rejected`
for suspicious content. Registered in the agent service as
`document_agent` v0.5.2, with a `POST /agents/document/run` endpoint.

Gap, stated plainly: the lumper, scale, and detention extractors exist
only in the TypeScript API in this version. The Python agent classifies
those types but does not extract them; its graph ends `skipped` for them
with that reason recorded.

## Testing

- `apps/api/tests/extraction.test.ts` (20 tests): unit tests over the
  fixture texts against `documents-expected.json` (every fixture to its
  expected fields and validation outcome), weight-mismatch, amount
  mismatch, missing signature, suspicious content, empty document; API
  tests for the extract flow, multi-page page count, unknown-type 409,
  real-tesseract OCR extraction, suspicious-content rejection, cross-
  tenant 404, and the pipeline job.
- `apps/agents/tests/test_document_agent.py` (13 tests): classifier,
  extractors, graph states, and the run endpoint against the same
  fixtures (copied under `apps/agents/tests/fixtures/`).
- The OCR fixture image (`pod-image.png`) is rendered with DejaVu Sans
  28px: the default PIL bitmap font OCRs too noisily for the extraction
  tests (load number, receiver, and signature were misread).

## Known limitations

- Rules only: a layout that phrases a field differently is left null for
  human review. That is the designed fallback, not a bug.
- No LLM extraction (no API key on this VM).
- Amounts and dates are parsed in US formats only (MM/DD/YYYY,
  YYYY-MM-DD, `$1,234.56`).
- Extraction runs on the latest stored version only; re-extract after a
  version upload to get fresh fields.

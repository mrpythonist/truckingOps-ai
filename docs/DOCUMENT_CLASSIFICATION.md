# Document Classification (v0.5.1)

Rules-based classification of rate confirmations, BOLs, PODs, invoices,
lumper receipts, scale tickets, detention approvals, other supporting
documents, and unknown documents.

## How it works

`services/documentClassifier.ts` scores the extracted text against
weighted signals per type. Title patterns weigh 3, field patterns 2,
generic keywords 1. The confidence of a verdict **is** the fraction of
that type's signals present in the text — an explainable number, not a
model score.

A type wins only when all three hold:

- at least 2 distinct signals matched,
- normalized score >= 0.34,
- margin over the runner-up >= 0.05.

Otherwise the document is `unknown` (nothing recognizable) or `other`
(it looks like a trucking document — a load number or trucking
vocabulary is present — but matches no known type). A near-tie is
`unknown`, never a coin flip, and a single keyword never classifies a
document. `secondary_types` lists the other types that also cleared the
threshold, so the matcher (v0.5.3) can use them: a signed BOL that also
reads as a POD classifies as `bol` with `pod` secondary.

## Endpoints

- `POST /v1/documents/:id/classify` (`documents:process`): runs the
  classifier over the stored bytes (real `pdftotext` / `tesseract`),
  stores a `document_classifications` row, and updates `documents.type`
  — except for `unknown`, which never overwrites the type: the upload
  hint (or a human correction) is more informative than "could not
  tell".
- `GET /v1/documents/:id/classification`: latest verdict, or `null`.
- `GET /v1/documents/:id/classifications`: full history.
- `PATCH /v1/documents/:id` (`documents:process`, body `{type}`): a
  human corrects the type. Stored as a `manual` classification with
  confidence 1.0 and the previous type recorded.

## Pipeline

Uploads with a clean scan auto-enqueue the BullMQ job
`document.process` (only when the queue is enabled; the test suite runs
with `QUEUE_ENABLED=false`, where the job would wait forever with no
worker). The job runs the pipeline steps that exist so far — in v0.5.1
that is classification only; extraction (v0.5.2) and matching (v0.5.3)
extend the same job. A quarantined document fails the job honestly
instead of silently succeeding. Every step requires a clean malware
scan (409 while quarantined) and is audit-logged.

## What is NOT done

- Classification is rules-only: new broker layouts that use none of the
  known signals will land in `other`/`unknown` for a human to type.
  That is the designed fallback, not a gap to patch by lowering the
  threshold.
- No LLM classification exists (no API key on this VM) and none is
  needed for the current signal set.

## Tests

- `tests/classification.test.ts` (12): every fixture text classifies to
  its expected type at >= 0.5 confidence; near-tie is unknown; single
  keyword is unknown; `other` vs `unknown` distinction; API tests for
  BOL/POD/invoice/lumper/scale/detention PDFs, rate confirmation,
  signed BOL with POD secondary, OCR image classification, unknown
  handling + manual correction, quarantine block, cross-tenant 404,
  re-classification after a version upload, and the pipeline job
  handler.
- Fixtures: `tests/fixtures/generate_document_fixtures.py` +
  `documents-expected.json`.

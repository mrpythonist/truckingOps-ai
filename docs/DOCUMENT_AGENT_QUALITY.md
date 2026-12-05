# Document Agent Quality (v0.5.5)

The quality battery for the document agent: a synthetic test dataset
covering PDF formats, image-quality variations, multi-page documents,
and incorrect documents; a measured accuracy report; tenant-isolation
proof; and processing costs. Everything here is measured on the
synthetic fixtures, never on real customer documents (there are none
yet).

## The dataset

`tests/fixtures/generate_document_fixtures.py` builds the set
(`documents-expected.json` holds the expected classification, fields,
outcome, and page count per fixture). 20 fixtures:

- **Clean documents (7):** bol-1, pod-1, invoice-1, lumper-1, scale-1,
  detention-1, rc-1 (rate confirmation, from the load-intake set).
- **Multi-page (2):** bol-multipage (2 pages, fields split across
  pages, no pickup/delivery stops — needs_review), bol-3page (3 pages,
  pickup on page 1, delivery on page 3 — valid).
- **Partial / signed variants (2):** bol-partial (declares "Page 1 of
  2" but has 1 page), bol-signed-pod (a BOL carrying a POD — secondary
  type `pod`).
- **Incorrect documents (3):** invoice-wrong-total (amount due
  $2,700.00, line haul + fuel = $2,600.00), scale-mismatch (gross −
  tare ≠ net by 1,000 lbs), pod-unsigned (blank receiver/signature
  lines). All three must validate as `needs_review` — flagged, never
  silently corrected.
- **Non-trucking (2):** unknown-1 (a generic business letter),
  receipt-nontucking (a cafe receipt). Both must stay `unknown` and
  refuse extraction (409).
- **Image quality (3):** pod-image (clean 28px render), pod-lowres
  (14px render, half the pixels), pod-noisy (28px with 4,000 seeded
  gray speckles).
- **Scanned PDF (1):** bol-scanned — the bol-1 text as an image-only
  PDF with no text layer. `pdftotext` returns nothing for it.
- **Unreadable (2, not in the expected set):** bol-corrupt (a PDF
  truncated by 120 bytes) and bol-blank (a valid PDF with a blank
  page). Both must fail honestly with a 400, never with invented text.

## Measured results (2026-12-04)

Full table: `docs/DOCUMENT_AGENT_MEASUREMENTS.md`; machine-readable:
`docs/document-agent-measurements.json`. Run:
`npm run measure:document-agent --workspace=@truckingops/api`.

- Classification: **20/20 (100%)** — every fixture to its expected type.
- Field accuracy: **205/206 (99.5%)**.
- Validation outcomes: **18/18** — every incorrect document flagged
  `needs_review`, every clean document `valid`.
- Page counts: **18/18** (including the 3-page BOL).
- Processing time: mean 182 ms, median 28.9 ms, max 1,688.5 ms.
  Plain PDFs take ~25–35 ms; OCR images ~430–760 ms; the scanned PDF
  (render + OCR) ~1,320 ms.

The single field miss is honest OCR noise, not a bug: on the noisy
POD photo, tesseract reads the condition as "Good, no: damage noted"
(an extra colon from a speckle). The extractor reports the text as
read instead of "fixing" it — a human sees it in review. Nothing else
was lost on that photo: the delivery stop, receiver, and signature all
read correctly.

## What the battery found and fixed

Two real bugs, both in the shared extraction helpers, both fixed in
this version (with the same fixes applied to the Python mirror):

1. **A blank signature line swallowed the next line as a signature.**
   `lineValue` matched the whole document text, and `\s*` after a
   label crosses newlines — so "Shipper Signature:" with nothing after
   it captured "Pickup: Dallas, TX on 2026-12-10" as the signature
   and reported `shipper_signature_present: true` on a scanned BOL.
   Fixed: `lineValue` now matches one line at a time.
2. **A blank "Received by" line became a receiver name.** The same
   helper returned "____________________" as the receiver on an
   unsigned POD. Fixed: a value with no alphanumeric character (only
   underscores, dashes, dots) is not a value.
3. **OCR junk after a state code voided the delivery stop.**
   `parsePartyLine` required the last comma-part to be exactly two
   letters, so "Atlanta, GA : :" (speckle noise) lost the city and
   state. Fixed: the state is the leading two-letter token of the
   last part.

## What the battery added

- **Scanned-PDF OCR fallback** (`apps/api/src/services/documentText.ts`):
  when `pdftotext` succeeds but returns no text, the first 5 pages
  are rendered with `pdftoppm` (200 DPI) and OCRed with tesseract.
  The extraction record stores `text_method: 'pdf-ocr'` (vs `pdf`,
  `ocr`, `text`) so an audit can tell a clean PDF from an OCR read.
  A damaged PDF (`pdftotext` exits non-zero) does not get the
  fallback — the renderer fails on the same file. The fallback also
  benefits load intake: a scanned rate confirmation now OCRs instead
  of failing extraction. Limit: pages after the 5th are not read;
  a scanned document longer than 5 pages loses its tail.
- **Unreadable documents are a 400, not a 500.** `classifyDocument`
  and `extractDocument` map `EmptyDocumentError` to the same
  `VALIDATION_ERROR` the load-intake route already used ("No readable
  text was extracted from the document (blank page, damaged file, or
  unreadable image).").

## Tenant isolation

`apps/api/tests/tenantIsolation.test.ts` (5 tests): org B gets a 404
for every org A document surface — read, classify, extract, match,
classification, extraction, matches, delete — and org A documents
never appear in org B's document list. Org B cannot see org A's
loads, paperwork, collection summaries, discrepancies (list or
resolve/dismiss), or collection tasks (list, read, approve). A 404,
not a 403, so the response never confirms the record exists.

## Processing costs

- LLM cost: **$0.00 per document, 0 tokens** — the pipeline is
  deterministic rules over text extracted by local tools. This is by
  construction, not a measured estimate.
- Infrastructure cost (compute/storage) was **not measured** in this
  run and is not claimed. Wall-clock time is the only cost proxy
  recorded (see the measurements doc).

## Known limitations

- The OCR fallback reads at most 5 pages; longer scanned PDFs lose
  their tail (the page count still reports the real count, so the gap
  is visible).
- Free-text fields (condition, notes) carry OCR noise verbatim; only
  structured fields (dates, amounts, weights, load numbers) are
  validated.
- The noisy-photo result (condition with an extra colon) is the only
  measured OCR miss; heavier degradation (rotation, handwriting,
  fax-quality scans) was not tested — there are no fixtures for it.
- The Python agent mirrors the classifier/extractors for bol, pod,
  and invoice only; lumper, scale, and detention extraction remain
  TypeScript-only, and the Python agent has no PDF OCR fallback (it
  works on text, not files).

# Rate Confirmation Processing (v0.4.1)

## Pipeline

1. **Text extraction** (`services/documentText.ts`): PDF → `pdftotext
   -layout - -`, image (PNG/JPEG/TIFF/BMP) → `tesseract stdin stdout
   --psm 6`, plain text → passthrough. Both tools run via `spawn` with
   the buffer written to stdin (Node's `execFile` `input` option hangs
   in this environment — see the fix note in CHANGELOG [0.4.1]).
   Unsupported types throw `UnsupportedDocumentError` (honest 400);
   blank/damaged/unreadable documents throw `EmptyDocumentError`
   (honest 400). 10 MB cap. OCR text is normalized (`Ibs` → `lbs`).
2. **Structured extraction** (`services/rateConExtractor.ts`, mirrored in
   Python at `apps/agents/load_intake/extractor.py`): deterministic
   labelled regexes for broker, load number, rate-con number,
   pickup/delivery (city, state, date, time), line haul / fuel
   surcharge / accessorial / total (integer cents), commodity, weight,
   pieces, equipment, special instructions, payment terms. Every field
   carries a confidence (1.0 labelled, 0.7–0.9 inferred); overall
   confidence is the mean over the whole 21-field schema, so missing
   fields lower it (rc-1: 0.88, rc-3 missing fields: 0.61).
3. **Injection flagging**: embedded instruction patterns (`ignore
   previous instructions`, `approve this load`, `without human review`,
   role injection, `system prompt`) are recorded in
   `suspicious_content` / `suspicious_matches`. The text is data only;
   nothing in the pipeline acts on it.
4. **Storage**: `POST /v1/load-intake/extract` (inline `content_base64`
   + `mime_type`, or `document_id` for a synced email attachment)
   stores the extraction in `document_extractions` with
   `field_confidence` and status `pending`, or `needs_review` when the
   document is suspicious or overall confidence is below 0.7. A second
   extraction of the same document reuses the stored row unless
   `force: true`.
5. **Agent graph** (`apps/agents/load_intake/graph.py`): classify →
   extract → validate → draft. The validate node checks required
   fields, date order, and rate arithmetic (duplicate detection needs
   the database and runs in the API pipeline, v0.4.2). The draft always
   ends `awaiting_approval` (or `needs_review` with issues); the graph
   never approves a load. `POST /agents/load-intake/run` runs it over
   supplied text.

## Fixtures

`tests/fixtures/generate_rate_con_fixtures.py` regenerates everything:
`rc-1` (ACME, full fields, matches the mock email), `rc-2` (BlueLine,
different layout), `rc-3-missing-fields` (no commodity/weight/FSC),
`rc-4-wrong-dates` (delivery before pickup), `rc-5-same-load-different-broker`
(same load number as rc-1, different broker), `rc-injection` (embedded
instructions), `rc-image.png` (rendered rc-2 for OCR), `rc-empty.pdf`
(blank page), `unsupported.zip`, and `expected.json` (the field values
the extractor must find; used by the v0.4.5 accuracy measurement).

## What is NOT done

- No LLM extraction: there is no API key on this VM, and the extractor
  is rules-based by design so accuracy is measurable. An LLM extractor
  would sit behind the same provider interface later, if measured
  accuracy requires it.
- OCR is verified only on the rendered fixture image. Real scans and
  phone photos will vary; v0.4.5 measures accuracy on the fixture set
  only and says so.
- Document bytes are available only for synced email attachments
  (`email_attachments`). Uploaded documents land in Phase 4.

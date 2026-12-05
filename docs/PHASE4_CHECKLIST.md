# Phase 4 Checklist — Document Management Agent (v0.5.0–v0.5.5)

Objective: automate document collection, classification and validation.
Exit criteria: customers can securely process, classify, extract, match
and manage trucking documents with human review for uncertain cases.

## v0.5.0 Document Infrastructure — COMPLETE 2026-12-04

- [x] Secure file uploads (multipart, 10 MB cap, MIME allowlist, magic-byte validation).
- [x] S3-compatible storage (local backend default; AWS SDK v3 S3 backend tested against a stub server).
- [x] Document metadata (documents table + detail endpoint).
- [x] File validation (size, MIME, magic bytes, filename sanitization).
- [x] Document access permissions (`documents:process`, `documents:delete`; org-scoped queries).
- [x] Document preview (inline; clean scan required).
- [x] Document version history (`document_versions`; revised upload = new version).
- [x] Retention and deletion policies (policies + apply endpoint; soft delete + purge).

Verified: `tests/storage.test.ts` 3/3, `tests/documents.test.ts` 12/12;
full suite 138/138; migration 020 round-trip verified. See CHANGELOG
[0.5.0] and `docs/DOCUMENT_INFRASTRUCTURE.md`. Not done: no live S3
bucket (stub-tested only); no ClamAV on this VM (scanner `none`,
uploads quarantined by default).

## v0.5.1 Document Classification — COMPLETE 2026-12-04

- [x] Rate confirmation classification.
- [x] BOL classification.
- [x] POD classification.
- [x] Invoice classification.
- [x] Lumper receipt classification.
- [x] Other supporting document classification (scale ticket, detention approval).
- [x] Unknown document handling (unknown vs other; near-tie is unknown; manual correction).

Verified: `tests/classification.test.ts` 12/12 (unit + API + OCR);
migration 021 applied. See CHANGELOG [0.5.1] and
`docs/DOCUMENT_CLASSIFICATION.md`.

## v0.5.2 Document Extraction — COMPLETE 2026-12-04

Rules extractors for bol, pod, invoice, lumper receipt, scale ticket,
detention approval (+ rate confirmation reuse); shared helpers in
`extractionShared.ts` (rate-con extractor refactored to use them).
Validation: valid / needs_review / invalid; missing-signature,
weight-mismatch, and amount-mismatch issues; suspicious content stored
as `rejected`. Endpoints extract / extraction / extractions; pipeline
classify → extract (unknown/other stop after classify). Python mirror:
`document_agent` (classifier + bol/pod/invoice + rate con; lumper/scale/
detention are TS-only, graph ends `skipped` for them), registered
v0.5.2 with `POST /agents/document/run`. 20 new API tests + 13 new
agent tests; fixtures gained expected extractions/outcomes/page counts;
OCR image re-rendered with DejaVu Sans 28px. Web detail page shows the
extraction with an Extract button. Verified: full suite 170/170,
shared 3/3, agents 25/25, typecheck + ESLint + Prettier + ruff clean,
`next build` passes. See CHANGELOG [0.5.2], docs/DOCUMENT_EXTRACTION.md.

## v0.5.3 Document Matching — COMPLETE 2026-12-04

Exact load-number matching (`document_matches`, migration 022);
discrepancies (`document_discrepancies`): wrong load, ambiguous number,
duplicate, missing signature, missing page, amount mismatch, missing
POD, incomplete paperwork (one open row per document + load + type).
Paperwork checklist per load status; signed BOL satisfies POD via the
`pod` secondary type. Discrepancy queue with resolve/dismiss. Pipeline
job now classify → extract → match (best-effort). Fixed a v0.5.1 gap
with migration 023: `secondary_types` is now persisted and returned.
Python mirror: `document_agent/matcher.py` (pure functions). 13 new
API tests + 9 new agent tests; migrations 022/023 round-trip verified.
Web: match section on the document page, paperwork on the load page.
Verified: full suite 183/183, shared 3/3, agents 34/34, typecheck +
ESLint + Prettier + ruff clean, `next build` passes. See CHANGELOG
[0.5.3], docs/DOCUMENT_MATCHING.md.

- [x] Match documents to loads.
- [x] Detect duplicate documents.
- [x] Identify missing POD.
- [x] Identify incomplete paperwork.
- [x] Flag mismatched load numbers and inconsistent amounts.
- [x] Flag missing signatures and missing pages (never guessed).
- [ ] Detect mismatched load numbers.
- [ ] Detect inconsistent amounts.
- [ ] Flag discrepancies.

## v0.5.4 Document Collection Automation — COMPLETE 2026-12-04

One task per missing required document (`document_collection_tasks`,
migration 024), assigned to the driver (POD/BOL), broker (rate con),
or office (invoice, or unassigned loads), due in 48 hours, with a
prepared human message. Messages are drafts until approved; no mail
provider is wired, so nothing is sent by the system and there is no
send endpoint — the approved message goes to the office to send out of
band. Tasks auto-complete when their document matches the load, and
the linked discrepancy resolves with them. 9 new API tests + 4 new
agent tests; migration 024 round-trip verified. Python mirror:
`document_agent/collection.py`. Web: collection section on the load
page. Verified: full suite 192/192, shared 3/3, agents 38/38,
typecheck + ESLint + Prettier + ruff clean, `next build` passes. See
CHANGELOG [0.5.4], docs/DOCUMENT_COLLECTION.md.

## v0.5.5 Document Agent Quality — COMPLETE and VERIFIED

- [x] Create document test dataset.
- [x] Test different PDF formats.
- [x] Test image quality variations.
- [x] Test multi-page documents.
- [x] Test incorrect documents.
- [x] Test extraction accuracy.
- [x] Test tenant isolation.
- [x] Measure processing costs.

20-fixture dataset (clean, multi-page, incorrect, non-trucking,
image-quality, scanned, unreadable). Measured: classification 20/20,
field accuracy 205/206 (99.5%), outcomes 18/18, pages 18/18; mean 182
ms, median 28.9 ms, max 1,688.5 ms; LLM cost $0, infra cost unmeasured
(not claimed). Two real bugs found and fixed by the battery (blank
signature line swallowing the next line; blank "Received by" becoming
a receiver name) plus the OCR-noise state-code fix, all mirrored in
Python. Scanned-PDF OCR fallback added (first 5 pages, `pdf-ocr`);
unreadable documents are a 400, not a 500. Tenant isolation proven by
dedicated tests. New tests: quality (18) + tenant isolation (5) +
agents (3). Verified: full suite 215/215 (two consecutive runs),
shared 3/3, agents 41/41, typecheck + ESLint + Prettier + ruff clean,
`next build` passes. See CHANGELOG [0.5.5],
docs/DOCUMENT_AGENT_QUALITY.md, docs/DOCUMENT_AGENT_MEASUREMENTS.md.
Note: one full-suite run during this version showed a single
unreproduced failure (1/214) that did not recur; see the run log.

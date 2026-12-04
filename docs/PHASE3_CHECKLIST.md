# Phase 3 Checklist — First Production Agent: Load Intake (v0.4.0–v0.4.5)

Source: the master checklist
(`~/workspace/user/files/TruckingOps_AI_Ultimate_Project_Checklist.txt`),
Phase 3. This file is the per-version working record; the master
checklist is updated in the same change. Exit criteria: a customer can
connect an email account, receive load-related documents, extract
structured information, validate it and approve draft loads. Nothing in
the pipeline shows fabricated data; empty states are honest, and every
live connection that does not exist is labelled BLOCKED, not faked.

## v0.4.0 Email Integration — COMPLETE 2026-12-04

- [x] Gmail OAuth integration (authorization URL, callback, token exchange and refresh; tested against a local stub token server).
- [x] Microsoft Outlook integration architecture (Microsoft Graph client, same interface; never run against a live mailbox).
- [x] Secure token storage (AES-256-GCM, `integration_credentials`, never plaintext; tested).
- [x] Email synchronization (poll-based BullMQ `email.sync` job; sync runs recorded).
- [x] Attachment retrieval (stored in `email_attachments` with a linked `documents` row; 10 MB cap).
- [x] Email classification (deterministic rules: rate_confirmation / bol / pod / invoice / load_related / other, with confidence).
- [x] Duplicate email detection (provider message id + SHA-256 content hash; duplicate rows recorded, not re-processed).
- [x] Integration health monitoring (`GET /v1/integrations/:provider/health`).
- Verified: 9 integration tests pass; full suite 75/75; typecheck, ESLint, Prettier clean; `next build` passes (28 routes, incl. `/integrations`).

## v0.4.1 Rate Confirmation Processing — COMPLETE 2026-12-04

- [x] PDF processing (real `pdftotext` via spawn; verified on fixtures).
- [x] Image document processing (PNG/JPEG/TIFF/BMP via real `tesseract` 5.3.4; verified on a rendered fixture image).
- [x] OCR integration (tesseract CLI; normalized `Ibs` → `lbs`; no fake OCR output anywhere).
- [x] Structured extraction (deterministic rules-based extractor in TypeScript + mirrored in Python; per-field confidence; overall confidence is the schema mean).
- [x] Broker identification (labelled line, company-name fallback).
- [x] Load number extraction.
- [x] Pickup and delivery extraction (city/state/date/time, two layouts).
- [x] Rate extraction (line haul / FSC / accessorial / total in cents).
- [x] Commodity and weight extraction.
- [x] Appointment extraction (pickup/delivery times).
- [x] Special instruction extraction (plus embedded-instruction flagging, never followed).
- Verified: 8 API extraction tests + 10 agent load-intake tests pass; extractor matches `expected.json` for all fixtures in both languages; migration round-trip 018–019 verified; full suite API 83/83, agents 13/13, shared 3/3.

## v0.4.2 Load Validation — COMPLETE 2026-12-04

- [x] Define structured schemas (zod `rateConfirmationFieldsSchema`, shared with the extractor).
- [x] Validate required fields (missing required field → `invalid`).
- [x] Validate date formats (schema + real-calendar-date check).
- [x] Detect inconsistent information (delivery before pickup, rate arithmetic mismatch).
- [x] Detect duplicate loads (same load number in the org; revision case left to a human).
- [x] Detect missing information (recommended fields → `needs_review`).
- [x] Assign extraction confidence (overall + per-field; fields below 0.8 flagged).
- [x] Implement exception handling (issues recorded in `exceptions` when asked; mapped types; read-only by default).
- Verified: 14 validation tests pass; full suite API 97/97, agents 13/13, shared 3/3.

## v0.4.3 Load Management — COMPLETE 2026-12-04

- [x] Load creation (`POST /v1/loads`, draft with stops + version-1 rate confirmation).
- [x] Load editing (`PATCH /v1/loads/:id`, draft/pending_approval/exception only, 409 otherwise).
- [x] Load status management (`POST /v1/loads/:id/status` enforced transition map; approval refused here — Approval Center only; cancel cancels running workflows).
- [x] Broker association (org-validated broker_id, name shown in list/detail).
- [x] Driver association (org-validated driver_id, name shown).
- [x] Truck association (org-validated truck_id, unit number shown).
- [x] Load history (`GET /v1/loads/:id/activity`: audit log + approvals; `load.created` / `load.updated` / status entries).
- [x] Load search and filtering (`GET /v1/loads`: status, broker/driver/truck, load number, date range, free-text search; web pages `/loads` and `/loads/[id]`).
- Verified: 9 load tests pass; full suite API 106/106, agents 13/13, shared 3/3.

## v0.4.4 Human Approval — COMPLETE 2026-12-04

- [x] Generate draft loads (pipeline: email message → extract → validate → draft `pending_approval` + version-1 rate confirmation + `load_draft` approval).
- [x] Display extracted information (approval detail page: extracted-fields table with confidence).
- [x] Display source documents (payload source-document metadata; load detail marks the source document).
- [x] Highlight uncertain fields (confidence < 0.8 highlighted on the approval page and the load page; payload `uncertain_fields`).
- [x] Approve load creation (existing Approval Center, MFA step-up; decision column bug fixed — `decision` now stores the decision, not the note).
- [x] Reject extracted information (reject creates `approval_rejected` exception; load stays `pending_approval` for human edit/cancel).
- [x] Allow manual correction (`edited` decisions apply whitelisted load fields with rate/date re-checks; unknown fields and foreign-tenant ids rejected).
- [x] Record approval history (decisions + edits + notes in audit; `/v1/approvals/history`).
- [x] Revised rate confirmation creates a new version + `load_change` approval, never silently replaces (approving it applies the new rate; load status untouched).
- [x] Duplicate email → no second draft (sync `duplicate` skipped; re-run returns the existing draft).
- [x] Embedded-instruction document blocked with high-severity `compliance_flag` exception, no draft.
- Verified: 9 pipeline tests pass; full suite API 115/115, agents 13/13, shared 3/3.

## v0.4.5 Load Intake Agent Production Readiness — COMPLETE 2026-12-04 (except pilot acceptance — BLOCKED, see below)

- [x] Test realistic documents (rc-1, rc-2: 17/17 fields each; drafts created).
- [x] Test incorrect documents (rc-4 wrong dates: drafted as `needs_review`, `inconsistent_dates` flagged, dates stored as extracted).
- [x] Test duplicate emails (mock-msg-3: `duplicate_skipped`, no draft).
- [x] Test missing fields (rc-3: drafted as `needs_review`, missing fields null).
- [x] Test unsupported attachments (zip: `unsupported_attachment`, no draft).
- [x] Test extraction failures (blank PDF: `extraction_failed`, no draft).
- [x] Measure field-level accuracy (119/119, 100% on the 7-fixture synthetic set; see `docs/LOAD_INTAKE_MEASUREMENTS.md`).
- [x] Measure processing time (text PDFs median ~20 ms; OCR median ~1.0 s; end-to-end pipeline under 1 s per message locally).
- [x] Measure cost per processed load ($0.00 LLM, 0 tokens; infrastructure cost unmeasured, not claimed).
- [ ] Complete pilot acceptance testing — **BLOCKED (Aqib-only)**: needs a real customer pilot. No pilot exists; left unchecked, not complete.
- Verified: 5 battery tests + 3 measurement tests pass; full suite API 123/123, agents 13/13, shared 3/3.

# Load Validation (v0.4.2)

## Rules

`services/loadValidation.ts` checks an extraction (from the v0.4.1
extractor or any caller) and returns an outcome plus issues. It never
changes a value: a failed check is reported, and a human (v0.4.4) or the
pipeline decides what happens next.

| Check | Issue code | Severity | Outcome effect |
| ----- | ---------- | -------- | -------------- |
| Required field missing (broker, load number, pickup/delivery city/state/date, total rate) | `missing_field` | error | `invalid` |
| Recommended field missing (commodity, weight, pieces, equipment, payment terms) | `missing_information` | warning | `needs_review` |
| Field fails the zod schema (bad format, negative money, bad state code) | `invalid_format` | error | `invalid` |
| Date is not a real calendar date (`2026-13-40`) | `invalid_format` | error | `needs_review` |
| Delivery date before pickup date | `inconsistent_dates` | error | `needs_review` |
| Line haul + fuel + accessorial ≠ total | `rate_mismatch` | error | `needs_review` |
| Field confidence below 0.8 | `low_confidence` | warning | `needs_review` |
| Embedded instructions in the source document | `suspicious_content` | error | `needs_review` |
| Same load number already exists in the org | `duplicate_candidate` | warning | `needs_review` |
| Same document content hash already stored (different document) | `duplicate_document` | warning | `needs_review` |

Outcomes: `valid` (no issues), `needs_review` (issues a human should
look at), `invalid` (a required field is missing, or the payload does
not parse). A revised rate confirmation for the same load is a real
case, so a duplicate candidate is a review flag, not a rejection.

## API

`POST /v1/load-intake/validate` — body `{fields, field_confidence?,
overall_confidence?, suspicious_content?, suspicious_matches?,
document_id?, document_sha256?, record_exceptions?}`. By default the
endpoint is read-only. With `record_exceptions: true` each issue is
written to the `exceptions` table (type mapping: missing field/information
→ `missing_field`; duplicate load/document → `duplicate_candidate`;
rate/date/format/suspicious → `document_mismatch`; severity error →
`high`, warning → `medium`) and the exception ids are returned.

## Agent parity

The Python graph's validate node (`apps/agents/load_intake/graph.py`)
applies the same field-level rules that need no database (required
fields, date order, rate arithmetic, low confidence, suspicious
content). Duplicate checks need the database and run only in the API.

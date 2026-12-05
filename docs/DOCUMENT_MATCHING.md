# Document Matching (v0.5.3)

Documents are linked to loads by the load number their extraction
carried, and everything that does not add up becomes a discrepancy —
a human work item, never a silent failure.

## Matching

`matchDocumentToLoad` (in `services/documentMatching.ts`) needs an
extraction first (409 otherwise) and a load number in it (409 when the
extraction has none):

- Exactly one load in the organization carries that number: the
  document matches it (method `exact_load_number`, confidence 1.0),
  `documents.load_id` is set, and an audit entry `document.matched` is
  written. Re-matching replaces the previous match row.
- No load carries the number: no match, and an open `wrong_load`
  discrepancy is recorded. A POD for the wrong load never matches.
- Two or more loads share the number: no match, and an
  `ambiguous_load_number` discrepancy is recorded with the candidate
  load ids. A human picks the load.

The queue job `document.process` now runs classify → extract → match.
Matching is best-effort there: a document whose load does not exist yet
still completes the job, with the `wrong_load` discrepancy as the
record; a human re-runs the match later.

## Discrepancy checks

Run when a document matches (and refreshable per load). Each type opens
at most one open row per document + load: re-running the checks never
duplicates an open discrepancy.

| Type                    | Severity | Rule                                                                                                                                                                                                                                                                         |
| ----------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wrong_load`            | error    | No load carries the extracted load number.                                                                                                                                                                                                                                   |
| `ambiguous_load_number` | error    | Two or more loads share the number.                                                                                                                                                                                                                                          |
| `duplicate`             | warning  | Another document of the same type, matched to the same load, carries the same identity value (BOL number, invoice number, receipt number, ticket number, broker for rate confirmations). A document with no identity value is not flagged — it cannot be proven a duplicate. |
| `missing_signature`     | error    | A POD with no receiver signature. Flagged, never treated as a confirmed delivery.                                                                                                                                                                                            |
| `missing_page`          | error    | The text declares more pages ("Page X of Y") than the file has (from `pdfinfo`).                                                                                                                                                                                             |
| `amount_mismatch`       | warning  | An invoice total that differs from the load's rate. Compared, never corrected.                                                                                                                                                                                               |
| `missing_pod`           | error    | A delivered (or invoiced/paid) load with no POD and no signed BOL standing in for one.                                                                                                                                                                                       |
| `incomplete_paperwork`  | error    | Any other required document type missing for the load's status.                                                                                                                                                                                                              |

## Paperwork

`GET /v1/loads/:id/paperwork` returns the load's required-document
checklist, the matched documents, and the open discrepancies.

Required by status: rate confirmation once the load leaves `draft`;
BOL once picked up; POD once delivered; invoice once invoiced. A signed
BOL satisfies the POD requirement: the classifier marks it with a `pod`
secondary type, so no second file is needed.

`POST /v1/loads/:id/discrepancies/refresh` recomputes the load-level
discrepancies (`missing_pod`, `incomplete_paperwork`) from the current
paperwork state. It also runs automatically after every match.

## Endpoints

- `POST /v1/documents/:id/match` — match (`documents:process`, idempotent).
- `GET /v1/documents/:id/matches` — match history.
- `GET /v1/loads/:id/paperwork` — checklist + matched documents + open discrepancies (`loads:view`).
- `POST /v1/loads/:id/discrepancies/refresh` — recompute load-level discrepancies (`loads:edit`).
- `GET /v1/discrepancies` — the queue, filterable by `load_id`, `document_id`, `status`, `type` (`documents:view`).
- `POST /v1/discrepancies/:id/resolve` and `/:id/dismiss` — close one (`documents:process`, audit-logged). No new permissions were added for this version; it reuses `documents:view`, `documents:process`, `loads:view`, `loads:edit`.

## The secondary-types fix (migration 023)

v0.5.1 computed `secondary_types` but never stored them: the column did
not exist, so the matcher could not read them and the API never
returned them. Migration 023 adds `secondary_types TEXT[]` to
`document_classifications`; the pipeline now persists the classifier's
value, and the classification endpoints return it. Rows classified
before this version keep an empty array until re-classified.

## Python agent mirror

`apps/agents/document_agent/matcher.py` mirrors the rules as pure
functions over plain dicts (no database): `required_document_types`,
`paperwork_checklist` (including the signed-BOL-as-POD rule),
`match_by_load_number`, `find_duplicate_documents`,
`detect_missing_page`, `check_invoice_amount`. Tested in
`apps/agents/tests/test_document_matcher.py` (9 tests) against the same
fixtures.

## Testing

- `apps/api/tests/matching.test.ts` (13 tests): exact match + link,
  wrong load, ambiguous number, duplicate, missing signature, missing
  page, amount mismatch, match-without-extraction 409, cross-tenant
  404, signed BOL satisfying POD, missing POD on a delivered load,
  discrepancy queue resolve/dismiss, and the pipeline job matching in
  one run.
- Migration 022 (matches + discrepancies) and 023 (secondary types)
  round-trip verified on dev; `tests/migrations.test.ts` expects
  twenty-three migrations and the two new tables.

## Known limitations

- Matching is exact load-number only: a typo'd load number opens a
  `wrong_load` discrepancy for a human instead of a fuzzy guess.
- The load's rate used for the amount check is the stored
  `total_rate_cents`; a load with no rate cannot be amount-checked.
- Paperwork requirements are status-based, not contract-based: a broker
  that requires a scale ticket on every load is not modelled yet.

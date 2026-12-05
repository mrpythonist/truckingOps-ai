# Document Infrastructure (v0.5.0)

Secure uploads, S3-compatible storage, metadata, file validation, access
permissions, preview, version history, retention and deletion.

## What exists

- **Uploads:** `POST /v1/documents/upload` (multipart field `file`, 10 MB
  cap, `documents:upload` permission). The file is validated before it is
  stored: the MIME type must be in the supported set (PDF, plain text,
  PNG, JPEG, TIFF, BMP) and must match the file's magic bytes — a renamed
  executable or archive is rejected with 400, not stored. Filenames are
  sanitized (basename, printable ASCII, 200 characters max).
- **Deduplication:** files are hashed (SHA-256) and deduplicated within
  the organization. Re-uploading identical bytes returns the existing
  document with `duplicate: true` (200, not an error); the same bytes in
  another organization are a separate document.
- **Storage:** `services/storageService.ts` has one interface and two
  backends. `local` (default, `STORAGE_BACKEND=local`) writes under
  `STORAGE_LOCAL_DIR` (default `<repo>/.storage`, gitignored); it is what
  development and tests use because MinIO is not provisioned on this VM.
  `s3` (`STORAGE_BACKEND=s3`) uses the AWS SDK v3 against any
  S3-compatible endpoint (`S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`,
  `S3_ACCESS_KEY`, `S3_SECRET_KEY`, path-style for MinIO). The S3 backend
  is tested against an in-process stub S3 server (see
  `tests/storage.test.ts`), which verifies the SigV4 Authorization header
  and put/get/head/delete round-trips — not against a live bucket. The
  bucket must already exist; the service never creates it. Storage keys
  are `org/<orgId>/documents/<documentId>/v<version>/<filename>` and are
  validated against traversal (`..`, absolute paths, backslashes).
- **Malware scanning:** `services/malwareScanService.ts`. A document may
  only be processed (classified, extracted, matched) once its
  `malware_scan_status` is `clean`; preview and download enforce the same
  gate (409 while quarantined). `MALWARE_SCANNER` selects the engine:
  - `none` (default): no scanner is configured. Uploads stay `pending`
    and are never processed. This is the secure default, not a clean
    verdict.
  - `clamav`: the real `clamscan` binary reads the bytes from stdin
    (exit 0 clean, 1 infected, 2 failed; missing binary means
    `unavailable`, which leaves the document `pending`).
  - `stub`: test-only. Flags a buffer only when it contains the EICAR
    standard anti-malware test string. It proves the quarantine flow in
    tests and must never be used in production.
- **Versions:** `POST /v1/documents/:id/versions` stores a revised file
  as a new version (new storage key, new `document_versions` row, the
  documents row points at the current version) and re-scans it. Old
  versions stay retrievable until purge. `GET /v1/documents/:id/versions`
  lists history newest first.
- **Access permissions:** `documents:view` (all tenant roles except
  Platform Admin), `documents:upload` (Owner, Dispatcher, Office/AR
  Clerk), `documents:process` (Owner, Dispatcher, Office/AR Clerk —
  classify/extract/match, used from v0.5.1), `documents:delete` (Owner
  only — soft delete, purge, retention policies). Every document query
  is org-scoped; another organization's id returns 404. Upload, preview,
  download, version, delete, purge, and retention actions are audit-logged.
- **Retention:** `document_retention_policies` (one per organization and
  document type, or `all`). `POST /v1/documents/retention-policies`
  creates or replaces a policy; `POST /v1/documents/retention/apply`
  soft-deletes or purges documents past their deadline. A document's
  `retain_until` is set at upload from the matching policy; documents
  without a policy are kept indefinitely. Reclassification (v0.5.1) does
  not move an existing deadline.
- **Deletion:** `DELETE /v1/documents/:id` soft-deletes (hidden from
  lists, files kept). `POST /v1/documents/:id/purge` deletes every stored
  version from storage and then the rows. Purge is the only hard delete.

## What is NOT done

- No live S3/MinIO bucket exists on this VM; the S3 client is tested
  against a stub server only. Point `STORAGE_BACKEND=s3` at a real
  endpoint and bucket before relying on it in production.
- No ClamAV daemon or `clamscan` binary is installed on this VM, so the
  default scanner is `none` and uploads stay quarantined until one is
  configured. Install ClamAV (`apt-get install clamav`) and set
  `MALWARE_SCANNER=clamav` to enable real scanning.
- Email attachments (Phase 3) still store bytes in Postgres
  (`email_attachments.content`); they are not migrated to this storage.
  That migration is a later cleanup, not a Phase 4 requirement.
- No document content is ever executed: files are treated as data only.

## Tests

- `tests/storage.test.ts` (3): local round-trip + unsafe-key rejection,
  S3 stub round-trip with SigV4 header, S3 misconfiguration error.
- `tests/documents.test.ts` (12): upload + preview bytes, PDF metadata,
  duplicate handling (same org / other org), rejection cases, EICAR
  quarantine, no-scanner quarantine, list/filter/search, versions,
  cross-tenant 404 + Dispatcher delete 403, soft delete + purge,
  retention apply.
- Migration 020 is covered by the migration round-trip test (see
  `tests/migrations.test.ts`); run it explicitly after any migration
  change: the down migration drops the new tables and permissions.

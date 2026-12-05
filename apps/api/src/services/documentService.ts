import { createHash } from 'node:crypto';
import path from 'node:path';
import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { isSupportedMimeType } from './documentText';
import { MAX_ATTACHMENT_BYTES } from './emailSyncService';
import { scanDocument, type ScanResult } from './malwareScanService';
import { getStorageBackend } from './storageService';

/**
 * Document service (v0.5.0): uploads, versions, access, retention.
 *
 * Every document is org-scoped at the query level; a document id from
 * another organization is indistinguishable from a missing one (404).
 * Files are validated before they are stored (size, MIME allowlist,
 * magic bytes), deduplicated by SHA-256 within the organization, and
 * malware-scanned before they may be processed — see
 * malwareScanService.ts for the quarantine rule.
 */

export const DOCUMENT_TYPES = [
  'rate_confirmation',
  'bol',
  'pod',
  'invoice',
  'lumper_receipt',
  'scale_ticket',
  'detention_approval',
  'other',
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export interface DocumentRow {
  id: string;
  organization_id: string;
  load_id: string | null;
  driver_id: string | null;
  truck_id: string | null;
  type: DocumentType;
  original_filename: string;
  storage_key: string;
  mime_type: string | null;
  // pg returns BIGINT as a string at runtime; coerced to number at the
  // API serialization boundary (documentView in the route).
  size_bytes: number | string | null;
  sha256: string;
  source: string;
  source_message_id: string | null;
  malware_scan_status: 'pending' | 'clean' | 'infected' | 'failed';
  current_version: number;
  retain_until: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DocumentVersionRow {
  id: string;
  document_id: string;
  version: number;
  storage_key: string;
  sha256: string;
  // pg returns BIGINT as a string at runtime; see DocumentRow.
  size_bytes: number | string | null;
  mime_type: string | null;
  supersede_reason: string | null;
  created_by: string | null;
  created_at: string;
}

export interface RetentionPolicyRow {
  id: string;
  organization_id: string;
  document_type: string;
  retention_days: number;
  action: 'soft_delete' | 'purge';
  created_at: string;
  updated_at: string;
}

const DOCUMENT_COLUMNS = `id, organization_id, load_id, driver_id, truck_id, type,
  original_filename, storage_key, mime_type, size_bytes, sha256, source,
  source_message_id, malware_scan_status, current_version, retain_until,
  created_by, created_at, updated_at, deleted_at`;

const MAGIC_BYTES: Array<{ mime: string; bytes: number[] }> = [
  { mime: 'application/pdf', bytes: [0x25, 0x50, 0x44, 0x46] }, // %PDF
  { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/jpg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/tiff', bytes: [0x49, 0x49, 0x2a, 0x00] },
  { mime: 'image/tiff', bytes: [0x4d, 0x4d, 0x00, 0x2a] },
  { mime: 'image/bmp', bytes: [0x42, 0x4d] }, // BM
];

/** Reject control characters and path separators; keep the name presentable. */
export function sanitizeFilename(raw: string): string {
  const base = path
    .basename(raw)
    .replace(/[^\x20-\x7e]/g, '')
    .trim();
  if (!base || base === '.' || base === '..') throw validationError('A valid filename is required');
  if (base.length > 200) throw validationError('Filename must be 200 characters or fewer');
  return base;
}

/**
 * Validate an upload before anything is stored. The declared MIME type
 * must be supported and must match the file's magic bytes — a renamed
 * executable or archive is rejected, not stored and scanned later.
 */
export function validateUpload(filename: string, mimeType: string, buffer: Buffer): void {
  if (!filename) throw validationError('A file is required');
  if (buffer.length === 0) throw validationError('Uploaded file is empty');
  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw validationError(`File exceeds the ${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB limit`);
  }
  const mime = mimeType.toLowerCase();
  if (!isSupportedMimeType(mime)) {
    throw validationError(`Unsupported file type: ${mimeType || 'unknown'}`);
  }
  if (mime === 'text/plain') {
    // Text must be decodable UTF-8 without NUL bytes (a binary blob
    // labelled .txt is not a text document).
    if (buffer.subarray(0, 8192).includes(0)) {
      throw validationError('Text file contains binary data');
    }
    return;
  }
  const magic = MAGIC_BYTES.filter((m) => m.mime === mime);
  const matches = magic.some((m) => m.bytes.every((b, i) => buffer[i] === b));
  if (!matches) {
    throw validationError(`File content does not match its declared type (${mimeType})`);
  }
}

export function storageKeyFor(
  organizationId: string,
  documentId: string,
  version: number,
  filename: string,
): string {
  return `org/${organizationId}/documents/${documentId}/v${version}/${filename}`;
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

async function assertAssociation(
  table: string,
  id: string | null | undefined,
  organizationId: string,
  label: string,
): Promise<void> {
  if (id === null || id === undefined) return;
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM ${table} WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [id, organizationId],
  );
  if (!row) throw validationError(`Unknown ${label}: ${id}`);
}

export interface CreateDocumentInput {
  organization_id: string;
  user_id: string;
  filename: string;
  mime_type: string;
  buffer: Buffer;
  type?: DocumentType;
  source?: 'upload' | 'email' | 'integration' | 'driver_app';
  load_id?: string | null;
  driver_id?: string | null;
  truck_id?: string | null;
  source_message_id?: string | null;
}

export interface CreateDocumentResult {
  document: DocumentRow;
  duplicate: boolean;
  scan: ScanResult;
}

/**
 * Store a new document. An identical file (same SHA-256) already held by
 * the organization is a duplicate: the existing document is returned and
 * nothing is stored twice. A revised file for the same logical document
 * goes through addVersion, not a second upload.
 */
export async function createDocument(input: CreateDocumentInput): Promise<CreateDocumentResult> {
  const filename = sanitizeFilename(input.filename);
  validateUpload(filename, input.mime_type, input.buffer);
  const type: DocumentType =
    input.type && DOCUMENT_TYPES.includes(input.type) ? input.type : 'other';
  const source = input.source ?? 'upload';
  await assertAssociation('loads', input.load_id, input.organization_id, 'load');
  await assertAssociation('drivers', input.driver_id, input.organization_id, 'driver');
  await assertAssociation('trucks', input.truck_id, input.organization_id, 'truck');

  const hash = sha256(input.buffer);
  const existing = await queryOne<DocumentRow>(
    `SELECT ${DOCUMENT_COLUMNS} FROM documents
     WHERE organization_id = $1 AND sha256 = $2 AND deleted_at IS NULL
     ORDER BY created_at ASC LIMIT 1`,
    [input.organization_id, hash],
  );
  if (existing) {
    // The duplicate reports the ORIGINAL document's scan verdict, not a
    // fresh one: a quarantined original stays quarantined.
    const scanStatus =
      existing.malware_scan_status === 'clean'
        ? 'clean'
        : existing.malware_scan_status === 'infected'
          ? 'infected'
          : existing.malware_scan_status === 'failed'
            ? 'failed'
            : 'unavailable';
    return {
      document: existing,
      duplicate: true,
      scan: {
        status: scanStatus,
        engine: 'dedup',
        details: 'Identical file already stored; scan verdict is the original upload\u2019s',
      },
    };
  }

  const storage = getStorageBackend();
  const doc = await withTransaction(async (client) => {
    const inserted = await client.query<DocumentRow>(
      `INSERT INTO documents
         (organization_id, load_id, driver_id, truck_id, type, original_filename,
          storage_key, mime_type, size_bytes, sha256, source, source_message_id,
          malware_scan_status, current_version, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, '', $7, $8, $9, $10, $11, 'pending', 1, $12)
       RETURNING ${DOCUMENT_COLUMNS}`,
      [
        input.organization_id,
        input.load_id ?? null,
        input.driver_id ?? null,
        input.truck_id ?? null,
        type,
        filename,
        input.mime_type,
        input.buffer.length,
        hash,
        source,
        input.source_message_id ?? null,
        input.user_id,
      ],
    );
    const row = inserted.rows[0];
    const key = storageKeyFor(input.organization_id, row.id, 1, filename);
    await client.query(`UPDATE documents SET storage_key = $1 WHERE id = $2`, [key, row.id]);
    await client.query(
      `INSERT INTO document_versions
         (organization_id, document_id, version, storage_key, sha256, size_bytes, mime_type, created_by)
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7)`,
      [
        input.organization_id,
        row.id,
        key,
        hash,
        input.buffer.length,
        input.mime_type,
        input.user_id,
      ],
    );
    // Retention deadline from the matching policy, if one exists.
    const policy = await client.query<{ retention_days: number }>(
      `SELECT retention_days FROM document_retention_policies
       WHERE organization_id = $1 AND document_type IN ($2, 'all')
       ORDER BY CASE WHEN document_type = $2 THEN 0 ELSE 1 END
       LIMIT 1`,
      [input.organization_id, type],
    );
    if (policy.rows[0]) {
      await client.query(
        `UPDATE documents SET retain_until = created_at + ($1 || ' days')::interval WHERE id = $2`,
        [String(policy.rows[0].retention_days), row.id],
      );
    }
    row.storage_key = key;
    return row;
  });

  // The bytes live in storage, not in Postgres: store first, then scan
  // the same bytes. A storage failure leaves the row with an empty key
  // and the upload is reported as failed (the row is removed).
  try {
    await storage.put(doc.storage_key, input.buffer, input.mime_type);
  } catch (err) {
    await query(`DELETE FROM documents WHERE id = $1`, [doc.id]);
    throw err;
  }
  const scan = await scanDocument(input.organization_id, doc.id, input.buffer);
  const refreshed = await getDocumentOrNull(input.organization_id, doc.id);
  return { document: refreshed ?? doc, duplicate: false, scan };
}

/** Store a revised file as a new version of an existing document. */
export async function addVersion(
  organizationId: string,
  documentId: string,
  userId: string,
  filename: string,
  mimeType: string,
  buffer: Buffer,
  supersedeReason?: string,
): Promise<{ document: DocumentRow; scan: ScanResult }> {
  const doc = await getDocumentOr404(organizationId, documentId);
  const cleanName = sanitizeFilename(filename);
  validateUpload(cleanName, mimeType, buffer);
  const hash = sha256(buffer);
  const storage = getStorageBackend();
  const nextVersion = doc.current_version + 1;
  const key = storageKeyFor(organizationId, documentId, nextVersion, cleanName);
  await storage.put(key, buffer, mimeType);
  const updated = await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO document_versions
         (organization_id, document_id, version, storage_key, sha256, size_bytes, mime_type, supersede_reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        organizationId,
        documentId,
        nextVersion,
        key,
        hash,
        buffer.length,
        mimeType,
        supersedeReason ?? null,
        userId,
      ],
    );
    const res = await client.query<DocumentRow>(
      `UPDATE documents SET storage_key = $1, sha256 = $2, size_bytes = $3,
         mime_type = $4, original_filename = $5, current_version = $6,
         malware_scan_status = 'pending', updated_at = now()
       WHERE id = $7 RETURNING ${DOCUMENT_COLUMNS}`,
      [key, hash, buffer.length, mimeType, cleanName, nextVersion, documentId],
    );
    return res.rows[0];
  });
  const scan = await scanDocument(organizationId, documentId, buffer);
  const refreshed = await getDocumentOrNull(organizationId, documentId);
  return { document: refreshed ?? updated, scan };
}

export async function getDocumentOrNull(
  organizationId: string,
  documentId: string,
): Promise<DocumentRow | null> {
  return queryOne<DocumentRow>(
    `SELECT ${DOCUMENT_COLUMNS} FROM documents
     WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [documentId, organizationId],
  );
}

export async function getDocumentOr404(
  organizationId: string,
  documentId: string,
): Promise<DocumentRow> {
  const doc = await getDocumentOrNull(organizationId, documentId);
  if (!doc) throw notFound('Document not found');
  return doc;
}

export interface ListDocumentsFilters {
  type?: string;
  load_id?: string;
  malware_scan_status?: string;
  search?: string;
  page: number;
  perPage: number;
}

export async function listDocuments(
  organizationId: string,
  filters: ListDocumentsFilters,
): Promise<{ rows: DocumentRow[]; total: number }> {
  const conditions = ['organization_id = $1', 'deleted_at IS NULL'];
  const params: unknown[] = [organizationId];
  let idx = 2;
  if (filters.type) {
    conditions.push(`type = $${idx++}`);
    params.push(filters.type);
  }
  if (filters.load_id) {
    conditions.push(`load_id = $${idx++}`);
    params.push(filters.load_id);
  }
  if (filters.malware_scan_status) {
    conditions.push(`malware_scan_status = $${idx++}`);
    params.push(filters.malware_scan_status);
  }
  if (filters.search) {
    conditions.push(`original_filename ILIKE $${idx++}`);
    params.push(`%${filters.search}%`);
  }
  const where = conditions.join(' AND ');
  const totalRow = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM documents WHERE ${where}`,
    params,
  );
  const rows = await query<DocumentRow>(
    `SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE ${where}
     ORDER BY created_at DESC LIMIT $${idx} OFFSET $${idx + 1}`,
    [...params, filters.perPage, (filters.page - 1) * filters.perPage],
  );
  return { rows, total: Number(totalRow?.count ?? 0) };
}

export async function listVersions(
  organizationId: string,
  documentId: string,
): Promise<DocumentVersionRow[]> {
  await getDocumentOr404(organizationId, documentId);
  return query<DocumentVersionRow>(
    `SELECT id, document_id, version, storage_key, sha256, size_bytes, mime_type,
            supersede_reason, created_by, created_at
     FROM document_versions
     WHERE organization_id = $1 AND document_id = $2 ORDER BY version DESC`,
    [organizationId, documentId],
  );
}

/** Soft delete: the row and its files stay until purged. */
export async function softDeleteDocument(
  organizationId: string,
  documentId: string,
): Promise<void> {
  const deleted = await queryOne<{ id: string }>(
    `UPDATE documents SET deleted_at = now(), updated_at = now()
     WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL RETURNING id`,
    [documentId, organizationId],
  );
  if (!deleted) throw notFound('Document not found');
}

/** Hard purge: every stored version is deleted from storage, then the rows. */
export async function purgeDocument(organizationId: string, documentId: string): Promise<void> {
  const doc = await queryOne<{ id: string; deleted_at: string | null }>(
    `SELECT id, deleted_at FROM documents WHERE id = $1 AND organization_id = $2`,
    [documentId, organizationId],
  );
  if (!doc) throw notFound('Document not found');
  const versions = await query<{ storage_key: string }>(
    `SELECT storage_key FROM document_versions WHERE document_id = $1`,
    [documentId],
  );
  const storage = getStorageBackend();
  for (const v of versions) {
    await storage.delete(v.storage_key).catch(() => undefined);
  }
  await query(`DELETE FROM documents WHERE id = $1`, [documentId]);
}

/**
 * A document may be processed only with a clean scan verdict. `pending`
 * (no scanner configured or scan not finished), `infected`, and `failed`
 * all block processing — the file stays quarantined.
 */
export function assertProcessable(doc: DocumentRow): void {
  if (doc.malware_scan_status !== 'clean') {
    throw conflict(
      `Document is quarantined (malware scan: ${doc.malware_scan_status}); processing is blocked until a clean scan verdict exists`,
    );
  }
}

export async function createRetentionPolicy(
  organizationId: string,
  userId: string,
  documentType: string,
  retentionDays: number,
  action: 'soft_delete' | 'purge',
): Promise<RetentionPolicyRow> {
  if (!DOCUMENT_TYPES.includes(documentType as DocumentType) && documentType !== 'all') {
    throw validationError(`Unknown document type: ${documentType}`);
  }
  if (!Number.isInteger(retentionDays) || retentionDays <= 0) {
    throw validationError('retention_days must be a positive integer');
  }
  const row = await queryOne<RetentionPolicyRow>(
    `INSERT INTO document_retention_policies
       (organization_id, document_type, retention_days, action, created_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (organization_id, document_type)
     DO UPDATE SET retention_days = EXCLUDED.retention_days, action = EXCLUDED.action,
       updated_at = now()
     RETURNING id, organization_id, document_type, retention_days, action, created_at, updated_at`,
    [organizationId, documentType, retentionDays, action, userId],
  );
  return row!;
}

export async function listRetentionPolicies(organizationId: string): Promise<RetentionPolicyRow[]> {
  return query<RetentionPolicyRow>(
    `SELECT id, organization_id, document_type, retention_days, action, created_at, updated_at
     FROM document_retention_policies WHERE organization_id = $1 ORDER BY document_type`,
    [organizationId],
  );
}

/**
 * Apply the organization's retention policies. A document expires when
 * its own retain_until has passed, or when its type's policy (or the
 * 'all' policy) says created_at + retention_days has passed. Expired
 * documents are soft-deleted, or purged when the policy says so.
 * Returns what happened, per document, for the audit trail.
 */
export async function applyRetention(
  organizationId: string,
): Promise<{ soft_deleted: string[]; purged: string[] }> {
  const policies = await listRetentionPolicies(organizationId);
  const softDeleted: string[] = [];
  const purged: string[] = [];
  for (const policy of policies) {
    const expired = await query<{ id: string }>(
      `SELECT id FROM documents
       WHERE organization_id = $1 AND deleted_at IS NULL
         AND ($2 = 'all' OR type = $2)
         AND (
           (retain_until IS NOT NULL AND retain_until < now())
           OR (retain_until IS NULL AND created_at + ($3 || ' days')::interval < now())
         )`,
      [organizationId, policy.document_type, String(policy.retention_days)],
    );
    for (const doc of expired) {
      if (policy.action === 'purge') {
        await purgeDocument(organizationId, doc.id);
        purged.push(doc.id);
      } else {
        await softDeleteDocument(organizationId, doc.id);
        softDeleted.push(doc.id);
      }
    }
  }
  return { soft_deleted: softDeleted, purged };
}

import { query, queryOne } from '../db';
import { conflict, notFound } from '../errors';
import { audit } from './auditService';
import { getDocumentOr404, type DocumentRow } from './documentService';
import { extractTextFromBuffer, getPdfPageCount } from './documentText';
import { getStorageBackend } from './storageService';

/**
 * Document matching (v0.5.3): link documents to loads by the extracted
 * load number, flag everything that needs a human, and report what
 * paperwork a load still needs.
 *
 * Rules, stated plainly:
 * - A document matches a load only on an exact load-number match against
 *   a load in the same organization. A POD for the wrong load never
 *   matches; it gets a `wrong_load` discrepancy instead.
 * - A load number shared by two loads is ambiguous: no match, an
 *   `ambiguous_load_number` discrepancy, and a human picks the load.
 * - A signed BOL satisfies the POD requirement: the classifier marks it
 *   with a `pod` secondary type, so the load needs no second file.
 * - A missing signature or a missing page is flagged, never guessed at.
 * - Duplicates are detected on the document's identity field (BOL
 *   number, invoice number, receipt number, ticket number, broker for
 *   rate confirmations). A document with no identity value cannot be
 *   proven a duplicate, so it is not flagged.
 * - Amounts are compared, never corrected: an invoice total that differs
 *   from the load's rate is an `amount_mismatch` discrepancy.
 */

export type DiscrepancyType =
  | 'wrong_load'
  | 'ambiguous_load_number'
  | 'duplicate'
  | 'missing_signature'
  | 'missing_page'
  | 'amount_mismatch'
  | 'missing_pod'
  | 'incomplete_paperwork';

export interface MatchRow {
  id: string;
  document_id: string;
  load_id: string;
  match_method: 'exact_load_number' | 'manual';
  confidence: number;
  matched_by: string | null;
  created_at: string;
}

export interface DiscrepancyRow {
  id: string;
  document_id: string | null;
  load_id: string | null;
  type: DiscrepancyType;
  severity: 'error' | 'warning';
  status: 'open' | 'resolved' | 'dismissed';
  details: Record<string, unknown>;
  created_by: string | null;
  resolved_by: string | null;
  created_at: string;
  resolved_at: string | null;
}

interface LoadRow {
  id: string;
  load_number: string | null;
  status: string;
  total_rate_cents: number | null;
}

interface ExtractionRow {
  extracted_data: {
    fields: Record<string, unknown>;
    page_count?: number;
  };
}

const MATCH_COLUMNS = `id, document_id, load_id, match_method, confidence, matched_by, created_at`;
const DISCREPANCY_COLUMNS = `id, document_id, load_id, type, severity, status, details, created_by, resolved_by, created_at, resolved_at`;

async function latestExtraction(
  organizationId: string,
  documentId: string,
): Promise<ExtractionRow | null> {
  return queryOne<ExtractionRow>(
    `SELECT extracted_data FROM document_extractions
     WHERE organization_id = $1 AND document_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [organizationId, documentId],
  );
}

async function latestClassificationSecondary(
  organizationId: string,
  documentId: string,
): Promise<string[]> {
  const row = await queryOne<{ secondary_types: string[] | null }>(
    `SELECT secondary_types FROM document_classifications
     WHERE organization_id = $1 AND document_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [organizationId, documentId],
  );
  return row?.secondary_types ?? [];
}

async function getLoadOr404(organizationId: string, loadId: string): Promise<LoadRow> {
  const load = await queryOne<LoadRow>(
    `SELECT id, load_number, status, total_rate_cents FROM loads
     WHERE organization_id = $1 AND id = $2 AND deleted_at IS NULL`,
    [organizationId, loadId],
  );
  if (!load) throw notFound('Load not found');
  return load;
}

/**
 * Open a discrepancy, or return the open one that already covers the
 * same document + load + type. Discrepancies are human work items: the
 * same problem must not open a second row every time the pipeline runs.
 */
export async function openDiscrepancy(
  organizationId: string,
  input: {
    document_id: string | null;
    load_id: string | null;
    type: DiscrepancyType;
    severity: 'error' | 'warning';
    details: Record<string, unknown>;
    created_by: string | null;
  },
): Promise<DiscrepancyRow> {
  const existing = await queryOne<DiscrepancyRow>(
    `SELECT ${DISCREPANCY_COLUMNS} FROM document_discrepancies
     WHERE organization_id = $1 AND document_id IS NOT DISTINCT FROM $2
       AND load_id IS NOT DISTINCT FROM $3 AND type = $4 AND status = 'open'
     ORDER BY created_at DESC LIMIT 1`,
    [organizationId, input.document_id, input.load_id, input.type],
  );
  if (existing) return existing;
  const created = await queryOne<DiscrepancyRow>(
    `INSERT INTO document_discrepancies
       (organization_id, document_id, load_id, type, severity, status, details, created_by)
     VALUES ($1, $2, $3, $4, $5, 'open', $6::jsonb, $7)
     RETURNING ${DISCREPANCY_COLUMNS}`,
    [
      organizationId,
      input.document_id,
      input.load_id,
      input.type,
      input.severity,
      JSON.stringify(input.details),
      input.created_by,
    ],
  );
  return created!;
}

/** The field that identifies a document of each type, for duplicate checks. */
const IDENTITY_FIELDS: Record<string, string> = {
  bol: 'bol_number',
  pod: 'bol_number',
  invoice: 'invoice_number',
  lumper_receipt: 'receipt_number',
  scale_ticket: 'ticket_number',
  rate_confirmation: 'broker_name',
};

async function checkDuplicate(
  organizationId: string,
  doc: DocumentRow,
  loadId: string,
  fields: Record<string, unknown>,
  userId: string | null,
): Promise<DiscrepancyRow | null> {
  const identityField = IDENTITY_FIELDS[doc.type];
  if (!identityField) return null;
  const identityValue = fields[identityField];
  if (identityValue === null || identityValue === undefined || identityValue === '') {
    return null;
  }
  const others = await query<{ id: string }>(
    `SELECT d.id FROM documents d
     JOIN document_matches m ON m.document_id = d.id AND m.organization_id = d.organization_id
     WHERE d.organization_id = $1 AND m.load_id = $2 AND d.type = $3
       AND d.id <> $4 AND d.deleted_at IS NULL`,
    [organizationId, loadId, doc.type, doc.id],
  );
  for (const other of others) {
    const otherExtraction = await latestExtraction(organizationId, other.id);
    const otherFields = (otherExtraction?.extracted_data.fields ?? {}) as Record<string, unknown>;
    if (otherFields[identityField] === identityValue) {
      return openDiscrepancy(organizationId, {
        document_id: doc.id,
        load_id: loadId,
        type: 'duplicate',
        severity: 'warning',
        details: {
          identity_field: identityField,
          identity_value: identityValue,
          duplicate_of_document_id: other.id,
        },
        created_by: userId,
      });
    }
  }
  return null;
}

async function checkMissingPage(
  organizationId: string,
  doc: DocumentRow,
  loadId: string,
  extraction: ExtractionRow,
  userId: string | null,
): Promise<DiscrepancyRow | null> {
  const bytes = await getStorageBackend().get(doc.storage_key);
  const { normalizedText } = await extractTextFromBuffer(doc.mime_type ?? '', bytes);
  const declared = [...normalizedText.matchAll(/page\s+(\d+)\s+of\s+(\d+)/gi)].map((m) =>
    Number(m[2]),
  );
  if (declared.length === 0) return null;
  const declaredPages = Math.max(...declared);
  const actualPages =
    extraction.extracted_data.page_count ?? (await getPdfPageCount(doc.mime_type ?? '', bytes));
  if (declaredPages <= actualPages) return null;
  return openDiscrepancy(organizationId, {
    document_id: doc.id,
    load_id: loadId,
    type: 'missing_page',
    severity: 'error',
    details: { declared_pages: declaredPages, actual_pages: actualPages },
    created_by: userId,
  });
}

async function runMatchChecks(
  organizationId: string,
  doc: DocumentRow,
  load: LoadRow,
  extraction: ExtractionRow,
  userId: string | null,
): Promise<DiscrepancyRow[]> {
  const found: DiscrepancyRow[] = [];
  const fields = extraction.extracted_data.fields as Record<string, unknown>;
  const duplicate = await checkDuplicate(organizationId, doc, load.id, fields, userId);
  if (duplicate) found.push(duplicate);
  if (doc.type === 'pod' && fields.signature_present === false) {
    found.push(
      await openDiscrepancy(organizationId, {
        document_id: doc.id,
        load_id: load.id,
        type: 'missing_signature',
        severity: 'error',
        details: { field: 'signature_present' },
        created_by: userId,
      }),
    );
  }
  const missingPage = await checkMissingPage(organizationId, doc, load.id, extraction, userId);
  if (missingPage) found.push(missingPage);
  if (doc.type === 'invoice') {
    const amountDue = fields.amount_due_cents as number | null;
    if (
      amountDue !== null &&
      amountDue !== undefined &&
      load.total_rate_cents !== null &&
      amountDue !== load.total_rate_cents
    ) {
      found.push(
        await openDiscrepancy(organizationId, {
          document_id: doc.id,
          load_id: load.id,
          type: 'amount_mismatch',
          severity: 'warning',
          details: {
            amount_due_cents: amountDue,
            load_total_rate_cents: load.total_rate_cents,
          },
          created_by: userId,
        }),
      );
    }
  }
  return found;
}

/**
 * Match a document to a load by its extracted load number. Returns the
 * match (or null when no load carries that number) plus any
 * discrepancies the match surfaced. The document must already be
 * extracted; a document with no extracted load number cannot be matched.
 */
export async function matchDocumentToLoad(
  organizationId: string,
  documentId: string,
  userId: string | null,
): Promise<{ document: DocumentRow; match: MatchRow | null; discrepancies: DiscrepancyRow[] }> {
  const doc = await getDocumentOr404(organizationId, documentId);
  const extraction = await latestExtraction(organizationId, documentId);
  if (!extraction) {
    throw conflict('Extract the document before matching it to a load');
  }
  const fields = extraction.extracted_data.fields as Record<string, unknown>;
  const loadNumber = fields.load_number as string | null;
  if (!loadNumber) {
    throw conflict('No load number was extracted from this document; it cannot be matched');
  }
  const loads = await query<LoadRow>(
    `SELECT id, load_number, status, total_rate_cents FROM loads
     WHERE organization_id = $1 AND load_number = $2 AND deleted_at IS NULL ORDER BY created_at`,
    [organizationId, loadNumber],
  );
  if (loads.length === 0) {
    const discrepancy = await openDiscrepancy(organizationId, {
      document_id: doc.id,
      load_id: null,
      type: 'wrong_load',
      severity: 'error',
      details: { load_number: loadNumber },
      created_by: userId,
    });
    return { document: doc, match: null, discrepancies: [discrepancy] };
  }
  if (loads.length > 1) {
    const discrepancy = await openDiscrepancy(organizationId, {
      document_id: doc.id,
      load_id: null,
      type: 'ambiguous_load_number',
      severity: 'error',
      details: { load_number: loadNumber, candidate_load_ids: loads.map((l) => l.id) },
      created_by: userId,
    });
    return { document: doc, match: null, discrepancies: [discrepancy] };
  }
  const load = loads[0];
  await query(`DELETE FROM document_matches WHERE organization_id = $1 AND document_id = $2`, [
    organizationId,
    documentId,
  ]);
  const match = await queryOne<MatchRow>(
    `INSERT INTO document_matches
       (organization_id, document_id, load_id, match_method, confidence, matched_by)
     VALUES ($1, $2, $3, 'exact_load_number', 1.0, $4)
     RETURNING ${MATCH_COLUMNS}`,
    [organizationId, documentId, load.id, userId],
  );
  await query(
    `UPDATE documents SET load_id = $1, updated_at = now() WHERE id = $2 AND organization_id = $3`,
    [load.id, documentId, organizationId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: userId ? 'user' : 'system',
    actor_id: userId ?? 'document-pipeline',
    action: 'document.matched',
    subject_type: 'document',
    subject_id: documentId,
    details: { load_id: load.id, load_number: loadNumber, match_method: 'exact_load_number' },
  });
  const discrepancies = await runMatchChecks(organizationId, doc, load, extraction, userId);
  await refreshLoadDiscrepancies(organizationId, load.id, userId);
  return { document: doc, match: match!, discrepancies };
}

export async function getDocumentMatches(
  organizationId: string,
  documentId: string,
): Promise<MatchRow[]> {
  await getDocumentOr404(organizationId, documentId);
  return query<MatchRow>(
    `SELECT ${MATCH_COLUMNS} FROM document_matches
     WHERE organization_id = $1 AND document_id = $2 ORDER BY created_at DESC`,
    [organizationId, documentId],
  );
}

/** Required paperwork per load status. Optional types are listed only when present. */
export function requiredDocumentTypes(status: string): string[] {
  const required: string[] = [];
  if (!['draft', 'cancelled', 'exception'].includes(status)) {
    required.push('rate_confirmation');
  }
  if (['picked_up', 'in_transit', 'delivered', 'invoiced', 'paid'].includes(status)) {
    required.push('bol');
  }
  if (['delivered', 'invoiced', 'paid'].includes(status)) {
    required.push('pod');
  }
  if (['invoiced', 'paid'].includes(status)) {
    required.push('invoice');
  }
  return required;
}

export interface PaperworkItem {
  type: string;
  required: boolean;
  satisfied: boolean;
  document_ids: string[];
}

export interface LoadPaperwork {
  load: LoadRow;
  items: PaperworkItem[];
  discrepancies: DiscrepancyRow[];
  matched_documents: Array<{
    id: string;
    type: string;
    original_filename: string;
    extraction_status: string | null;
    secondary_types: string[];
  }>;
}

export async function getLoadPaperwork(
  organizationId: string,
  loadId: string,
): Promise<LoadPaperwork> {
  const load = await getLoadOr404(organizationId, loadId);
  const docs = await query<{
    id: string;
    type: string;
    original_filename: string;
    extraction_status: string | null;
  }>(
    `SELECT d.id, d.type, d.original_filename,
            (SELECT status FROM document_extractions e
             WHERE e.document_id = d.id ORDER BY e.created_at DESC LIMIT 1) AS extraction_status
     FROM documents d JOIN document_matches m ON m.document_id = d.id
     WHERE d.organization_id = $1 AND m.load_id = $2 AND d.deleted_at IS NULL
     ORDER BY d.created_at`,
    [organizationId, loadId],
  );
  const matched_documents = [];
  for (const doc of docs) {
    matched_documents.push({
      ...doc,
      secondary_types: await latestClassificationSecondary(organizationId, doc.id),
    });
  }
  const required = requiredDocumentTypes(load.status);
  const items: PaperworkItem[] = [];
  for (const type of ['rate_confirmation', 'bol', 'pod', 'invoice']) {
    const byType = matched_documents.filter((d) => d.type === type);
    let satisfied = byType.length > 0;
    let documentIds = byType.map((d) => d.id);
    if (type === 'pod' && !satisfied) {
      // A signed BOL doubles as the POD: the classifier marks it with a
      // `pod` secondary type, so no second file is needed.
      const bolAsPod = matched_documents.filter(
        (d) => d.type === 'bol' && d.secondary_types.includes('pod'),
      );
      if (bolAsPod.length > 0) {
        satisfied = true;
        documentIds = bolAsPod.map((d) => d.id);
      }
    }
    items.push({
      type,
      required: required.includes(type),
      satisfied,
      document_ids: documentIds,
    });
  }
  const discrepancies = await listDiscrepancies(organizationId, {
    load_id: loadId,
    status: 'open',
  });
  return { load, items, discrepancies, matched_documents };
}

/**
 * Recompute the load-level discrepancies (missing POD, missing required
 * paperwork) from the current paperwork state. Called after every match
 * and on demand; `openDiscrepancy` dedupes, so re-running is safe.
 */
export async function refreshLoadDiscrepancies(
  organizationId: string,
  loadId: string,
  userId: string | null,
): Promise<DiscrepancyRow[]> {
  const paperwork = await getLoadPaperwork(organizationId, loadId);
  const created: DiscrepancyRow[] = [];
  const pod = paperwork.items.find((i) => i.type === 'pod');
  if (pod?.required && !pod.satisfied) {
    created.push(
      await openDiscrepancy(organizationId, {
        document_id: null,
        load_id: loadId,
        type: 'missing_pod',
        severity: 'error',
        details: { load_status: paperwork.load.status },
        created_by: userId,
      }),
    );
  }
  for (const item of paperwork.items) {
    if (item.required && !item.satisfied && item.type !== 'pod') {
      created.push(
        await openDiscrepancy(organizationId, {
          document_id: null,
          load_id: loadId,
          type: 'incomplete_paperwork',
          severity: 'error',
          details: { missing_type: item.type, load_status: paperwork.load.status },
          created_by: userId,
        }),
      );
    }
  }
  return created;
}

export async function listDiscrepancies(
  organizationId: string,
  filters: { load_id?: string; document_id?: string; status?: string; type?: string },
): Promise<DiscrepancyRow[]> {
  const conditions = ['organization_id = $1'];
  const params: unknown[] = [organizationId];
  if (filters.load_id) {
    params.push(filters.load_id);
    conditions.push(`load_id = $${params.length}`);
  }
  if (filters.document_id) {
    params.push(filters.document_id);
    conditions.push(`document_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filters.type) {
    params.push(filters.type);
    conditions.push(`type = $${params.length}`);
  }
  return query<DiscrepancyRow>(
    `SELECT ${DISCREPANCY_COLUMNS} FROM document_discrepancies
     WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`,
    params as never[],
  );
}

async function setDiscrepancyStatus(
  organizationId: string,
  discrepancyId: string,
  status: 'resolved' | 'dismissed',
  userId: string,
): Promise<DiscrepancyRow> {
  const row = await queryOne<DiscrepancyRow>(
    `UPDATE document_discrepancies
     SET status = $1, resolved_by = $2, resolved_at = now()
     WHERE organization_id = $3 AND id = $4 AND status = 'open'
     RETURNING ${DISCREPANCY_COLUMNS}`,
    [status, userId, organizationId, discrepancyId],
  );
  if (!row) throw notFound('Discrepancy not found or already closed');
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: `document.discrepancy_${status}`,
    subject_type: 'document_discrepancy',
    subject_id: discrepancyId,
    details: { type: row.type },
  });
  return row;
}

export async function resolveDiscrepancy(
  organizationId: string,
  discrepancyId: string,
  userId: string,
): Promise<DiscrepancyRow> {
  return setDiscrepancyStatus(organizationId, discrepancyId, 'resolved', userId);
}

export async function dismissDiscrepancy(
  organizationId: string,
  discrepancyId: string,
  userId: string,
): Promise<DiscrepancyRow> {
  return setDiscrepancyStatus(organizationId, discrepancyId, 'dismissed', userId);
}

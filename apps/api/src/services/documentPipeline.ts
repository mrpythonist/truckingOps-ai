import type { PoolClient } from 'pg';
import { query, queryOne, withTransaction } from '../db';
import { conflict, validationError } from '../errors';
import { completeTasksForMatchedDocument } from './documentCollection';
import { matchDocumentToLoad } from './documentMatching';
import { audit } from './auditService';
import {
  classifyDocumentText,
  type ClassifiableType,
  type ClassificationResult,
} from './documentClassifier';
import {
  extractDocumentFields,
  validateDocumentExtraction,
  type DocumentExtractionResult,
  type ExtractableType,
} from './documentExtractors';
import { assertProcessable, getDocumentOr404, type DocumentRow } from './documentService';
import { EmptyDocumentError, extractTextFromBuffer, getPdfPageCount } from './documentText';
import { getStorageBackend } from './storageService';

/**
 * "No readable text" is a property of the uploaded file (blank page,
 * damaged file, unreadable image), not a server failure: report it as a
 * 400 with a plain message, the same way the load-intake route does.
 */
function readableTextOr400(err: unknown): never {
  if (err instanceof EmptyDocumentError) {
    throw validationError(
      'No readable text was extracted from the document (blank page, damaged file, or unreadable image).',
    );
  }
  throw err;
}

/**
 * Document pipeline (v0.5.1): classify, then (v0.5.2) extract, then
 * (v0.5.3) match. Each step runs on a clean-scanned document only and
 * writes its own audit trail; a step that cannot run leaves the
 * document untouched instead of guessing.
 *
 * The BullMQ job `document.process` runs the whole pipeline; the API
 * routes run individual steps on demand. The pipeline never approves
 * anything: uncertain results wait for a human.
 */

export interface ClassificationRow {
  id: string;
  document_id: string;
  type: ClassifiableType;
  confidence: number;
  method: 'rules' | 'manual';
  signals: Array<{ label: string; matched: boolean; weight: number }>;
  scores: Record<string, number>;
  secondary_types: string[];
  previous_type: string | null;
  created_by: string | null;
  created_at: string;
}

const CLASSIFICATION_COLUMNS = `id, document_id, type, confidence, method,
  signals, scores, secondary_types, previous_type, created_by, created_at`;

async function storeClassification(
  client: PoolClient,
  organizationId: string,
  documentId: string,
  previousType: string,
  result: ClassificationResult,
  method: 'rules' | 'manual',
  userId: string | null,
): Promise<ClassificationRow> {
  const res = await client.query<ClassificationRow>(
    `INSERT INTO document_classifications
       (organization_id, document_id, type, confidence, method, signals, scores, secondary_types, previous_type, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10)
     RETURNING ${CLASSIFICATION_COLUMNS}`,
    [
      organizationId,
      documentId,
      result.type,
      result.confidence,
      method,
      JSON.stringify(result.signals),
      JSON.stringify(result.scores),
      result.secondary_types,
      previousType,
      userId,
    ],
  );
  return res.rows[0];
}

/** Run the rules classifier over a document's stored bytes. */
export async function classifyDocument(
  organizationId: string,
  documentId: string,
  userId: string | null,
): Promise<{ document: DocumentRow; classification: ClassificationRow }> {
  const doc = await getDocumentOr404(organizationId, documentId);
  assertProcessable(doc);
  const bytes = await getStorageBackend().get(doc.storage_key);
  let normalizedText: string;
  try {
    ({ normalizedText } = await extractTextFromBuffer(doc.mime_type ?? '', bytes));
  } catch (err) {
    readableTextOr400(err);
  }
  const result = classifyDocumentText(normalizedText);
  const classification = await withTransaction(async (client) => {
    const stored = await storeClassification(
      client,
      organizationId,
      documentId,
      doc.type,
      result,
      'rules',
      userId,
    );
    // 'unknown' never overwrites the type: the upload hint (or a human
    // correction) is more informative than "could not tell". 'other' is
    // a real verdict and does overwrite.
    if (result.type !== 'unknown') {
      await client.query(`UPDATE documents SET type = $1, updated_at = now() WHERE id = $2`, [
        result.type,
        documentId,
      ]);
    }
    return stored;
  });
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: userId ? 'user' : 'system',
    actor_id: userId ?? 'document-pipeline',
    action: 'document.classify',
    subject_type: 'document',
    subject_id: documentId,
    details: { type: result.type, confidence: result.confidence, method: 'rules' },
  });
  const updated = await getDocumentOr404(organizationId, documentId);
  return { document: updated, classification };
}

/** A human corrects the type (used for `unknown`/`other` documents). */
export async function correctDocumentType(
  organizationId: string,
  documentId: string,
  userId: string,
  type: Exclude<ClassifiableType, 'unknown'>,
): Promise<{ document: DocumentRow; classification: ClassificationRow }> {
  const doc = await getDocumentOr404(organizationId, documentId);
  const result: ClassificationResult = {
    type,
    confidence: 1,
    signals: [],
    scores: {},
    secondary_types: [],
  };
  const classification = await withTransaction(async (client) => {
    const stored = await storeClassification(
      client,
      organizationId,
      documentId,
      doc.type,
      result,
      'manual',
      userId,
    );
    await client.query(`UPDATE documents SET type = $1, updated_at = now() WHERE id = $2`, [
      type,
      documentId,
    ]);
    return stored;
  });
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'document.type_correct',
    subject_type: 'document',
    subject_id: documentId,
    details: { previous_type: doc.type, type },
  });
  const updated = await getDocumentOr404(organizationId, documentId);
  return { document: updated, classification };
}

export async function getLatestClassification(
  organizationId: string,
  documentId: string,
): Promise<ClassificationRow | null> {
  await getDocumentOr404(organizationId, documentId);
  return queryOne<ClassificationRow>(
    `SELECT ${CLASSIFICATION_COLUMNS} FROM document_classifications
     WHERE organization_id = $1 AND document_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [organizationId, documentId],
  );
}

export async function listClassifications(
  organizationId: string,
  documentId: string,
): Promise<ClassificationRow[]> {
  await getDocumentOr404(organizationId, documentId);
  return query<ClassificationRow>(
    `SELECT ${CLASSIFICATION_COLUMNS} FROM document_classifications
     WHERE organization_id = $1 AND document_id = $2 ORDER BY created_at DESC`,
    [organizationId, documentId],
  );
}

export interface ExtractionRow {
  id: string;
  document_id: string;
  status: 'pending' | 'validated' | 'needs_review' | 'rejected';
  extracted_data: Record<string, unknown>;
  field_confidence: Record<string, number>;
  created_at: string;
}

const EXTRACTION_COLUMNS = `id, document_id, status, extracted_data, field_confidence, created_at`;

/**
 * Run field extraction for a document's classified type. The document
 * must already be classified to a known type: `unknown` and `other`
 * cannot be extracted (a human types them first). Suspicious content
 * is stored as `rejected` with the extraction evidence — the fields are
 * never trusted. A document with nothing usable extracted is also
 * `rejected`; anything with issues is `needs_review` for a human.
 */
export async function extractDocument(
  organizationId: string,
  documentId: string,
  userId: string | null,
): Promise<{ document: DocumentRow; extraction: ExtractionRow }> {
  const doc = await getDocumentOr404(organizationId, documentId);
  assertProcessable(doc);
  const classification = await getLatestClassification(organizationId, documentId);
  const type: ClassifiableType = classification?.type ?? (doc.type as ClassifiableType);
  if (type === 'unknown' || type === 'other') {
    throw conflict(
      `Document type ${type} cannot be extracted; classify it to a known type first (or correct the type manually)`,
    );
  }
  const bytes = await getStorageBackend().get(doc.storage_key);
  let normalizedText: string;
  let textMethod: string;
  try {
    ({ normalizedText, method: textMethod } = await extractTextFromBuffer(
      doc.mime_type ?? '',
      bytes,
    ));
  } catch (err) {
    readableTextOr400(err);
  }
  const pageCount = await getPdfPageCount(doc.mime_type ?? '', bytes);
  const extraction = extractDocumentFields(
    type as ExtractableType,
    normalizedText,
  ) as DocumentExtractionResult;
  const validation = validateDocumentExtraction(
    type as ExtractableType,
    extraction.fields as Record<string, unknown>,
  );
  const status: ExtractionRow['status'] = extraction.suspicious_content
    ? 'rejected'
    : validation.outcome === 'valid'
      ? 'validated'
      : validation.outcome === 'needs_review'
        ? 'needs_review'
        : 'rejected';
  const stored = await queryOne<ExtractionRow>(
    `INSERT INTO document_extractions
       (organization_id, document_id, extracted_data, field_confidence, status)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)
     RETURNING ${EXTRACTION_COLUMNS}`,
    [
      organizationId,
      documentId,
      // text_method records how the text was read (pdf / pdf-ocr / ocr /
      // text) so a later audit can tell a clean PDF from an OCR read.
      JSON.stringify({ ...extraction, page_count: pageCount, text_method: textMethod }),
      JSON.stringify(extraction.field_confidence),
      status,
    ],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: userId ? 'user' : 'system',
    actor_id: userId ?? 'document-pipeline',
    action: 'document.extract',
    subject_type: 'document',
    subject_id: documentId,
    details: {
      type,
      status,
      overall_confidence: extraction.overall_confidence,
      suspicious_content: extraction.suspicious_content,
      issues: validation.issues.length,
    },
  });
  return { document: doc, extraction: stored! };
}

export async function getLatestExtraction(
  organizationId: string,
  documentId: string,
): Promise<ExtractionRow | null> {
  await getDocumentOr404(organizationId, documentId);
  return queryOne<ExtractionRow>(
    `SELECT ${EXTRACTION_COLUMNS} FROM document_extractions
     WHERE organization_id = $1 AND document_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [organizationId, documentId],
  );
}

export async function listExtractions(
  organizationId: string,
  documentId: string,
): Promise<ExtractionRow[]> {
  await getDocumentOr404(organizationId, documentId);
  return query<ExtractionRow>(
    `SELECT ${EXTRACTION_COLUMNS} FROM document_extractions
     WHERE organization_id = $1 AND document_id = $2 ORDER BY created_at DESC`,
    [organizationId, documentId],
  );
}

/** The queue job: run the pipeline steps that exist so far (v0.5.3: classify + extract + match). */
export async function processDocument(
  organizationId: string,
  documentId: string,
): Promise<{
  classification: ClassificationRow;
  extraction: ExtractionRow | null;
  match: import('./documentMatching').MatchRow | null;
}> {
  const doc = await getDocumentOr404(organizationId, documentId);
  if (doc.malware_scan_status !== 'clean') {
    // A quarantined document must fail the job (and stay queued for a
    // retry after a clean scan), not silently succeed or pretend to be
    // missing.
    throw new Error(
      `Document ${documentId} is quarantined (malware scan: ${doc.malware_scan_status}); processing blocked`,
    );
  }
  const { classification } = await classifyDocument(organizationId, documentId, null);
  // Unknown/other documents stop after classification: extraction needs
  // a known type, and the job succeeding without one is the honest
  // outcome (a human types the document next).
  if (classification.type === 'unknown' || classification.type === 'other') {
    return { classification, extraction: null, match: null };
  }
  const { extraction } = await extractDocument(organizationId, documentId, null);
  // Matching is best-effort: a document whose load number matches no
  // load yet (the load may not exist) still completes the job; the
  // wrong_load discrepancy is the record, and a human re-runs the match.
  let match: import('./documentMatching').MatchRow | null = null;
  try {
    const matched = await matchDocumentToLoad(organizationId, documentId, null);
    match = matched.match;
    if (match) {
      await completeTasksForMatchedDocument(
        organizationId,
        match.load_id,
        matched.document.type,
        null,
      );
    }
  } catch {
    match = null;
  }
  return { classification, extraction, match };
}

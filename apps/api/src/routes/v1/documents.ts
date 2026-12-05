import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import multer, { type MulterError } from 'multer';
import { z } from 'zod';
import { validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { config } from '../../config';
import { logger } from '../../logger';
import { audit } from '../../services/auditService';
import { completeTasksForMatchedDocument } from '../../services/documentCollection';
import { getDocumentMatches, matchDocumentToLoad } from '../../services/documentMatching';
import {
  classifyDocument,
  correctDocumentType,
  extractDocument,
  getLatestClassification,
  getLatestExtraction,
  listClassifications,
  listExtractions,
} from '../../services/documentPipeline';
import { enqueueJob } from '../../services/queue';
import {
  addVersion,
  applyRetention,
  assertProcessable,
  createDocument,
  createRetentionPolicy,
  DOCUMENT_TYPES,
  getDocumentOr404,
  listDocuments,
  listRetentionPolicies,
  listVersions,
  purgeDocument,
  softDeleteDocument,
  type DocumentRow,
  type DocumentType,
} from '../../services/documentService';
import { MAX_ATTACHMENT_BYTES } from '../../services/emailSyncService';
import { getStorageBackend } from '../../services/storageService';

/**
 * Document routes (v0.5.0).
 *
 * Multipart uploads go through multer (memory storage, 10 MB cap); the
 * idempotency middleware is NOT applied router-wide here because it
 * hashes req.body before multer parses it and because preview/download
 * stream bytes instead of JSON. JSON POST routes apply it per-route.
 * Duplicate uploads are deduplicated by SHA-256 in the service, so a
 * retried identical upload returns the existing document instead of a
 * second copy.
 */

export const documentsRouter = Router();

documentsRouter.use(requireAuth, tenantContext);

function pagination(req: Request): { page: number; perPage: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 },
});

function uploadSingle(field: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    upload.single(field)(req, res, (err: unknown) => {
      if (err) {
        if ((err as MulterError).code === 'LIMIT_FILE_SIZE') {
          next(validationError(`File exceeds the ${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB limit`));
          return;
        }
        next(validationError(`Upload failed: ${(err as Error).message}`));
        return;
      }
      next();
    });
  };
}

interface UploadedFile {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}

/**
 * Enqueue the document pipeline after a clean scan. Only when the queue
 * is enabled: tests run with QUEUE_ENABLED=false, where enqueueing
 * would leave jobs waiting forever with no worker. A queue failure
 * never fails the upload — the document can always be processed
 * on demand via POST /:id/classify.
 */
async function enqueueDocumentProcess(
  organizationId: string,
  document: DocumentRow,
): Promise<boolean> {
  if (!config.QUEUE_ENABLED) return false;
  try {
    await enqueueJob(
      'document.process',
      { organization_id: organizationId, document_id: document.id },
      `document-${document.id}-v${document.current_version}`,
    );
    return true;
  } catch (err) {
    logger.warn({ err, document_id: document.id }, 'Failed to enqueue document processing');
    return false;
  }
}

function documentView(doc: DocumentRow): Record<string, unknown> {
  return {
    id: doc.id,
    organization_id: doc.organization_id,
    load_id: doc.load_id,
    driver_id: doc.driver_id,
    truck_id: doc.truck_id,
    type: doc.type,
    original_filename: doc.original_filename,
    mime_type: doc.mime_type,
    size_bytes: doc.size_bytes == null ? null : Number(doc.size_bytes),
    sha256: doc.sha256,
    source: doc.source,
    source_message_id: doc.source_message_id,
    malware_scan_status: doc.malware_scan_status,
    current_version: doc.current_version,
    retain_until: doc.retain_until,
    created_by: doc.created_by,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
  };
}

const uploadFields = z
  .object({
    type: z.enum(DOCUMENT_TYPES as unknown as [DocumentType, ...DocumentType[]]).optional(),
    load_id: z.string().uuid().optional(),
    driver_id: z.string().uuid().optional(),
    truck_id: z.string().uuid().optional(),
    supersede_reason: z.string().max(500).optional(),
  })
  .strict();

/** POST /v1/documents/upload — store a file, scan it, return the document. */
documentsRouter.post(
  '/upload',
  requirePermission('documents:upload'),
  uploadSingle('file'),
  async (req: Request, res: Response) => {
    const file = (req as Request & { file?: UploadedFile }).file;
    if (!file) throw validationError('A file is required (multipart field "file")');
    const fields = uploadFields.parse(req.body ?? {});
    const { document, duplicate, scan } = await createDocument({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      filename: file.originalname,
      mime_type: file.mimetype,
      buffer: file.buffer,
      type: fields.type,
      load_id: fields.load_id ?? null,
      driver_id: fields.driver_id ?? null,
      truck_id: fields.truck_id ?? null,
    });
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: duplicate ? 'document.upload.duplicate' : 'document.upload',
      subject_type: 'document',
      subject_id: document.id,
      details: { filename: file.originalname, size_bytes: file.buffer.length, scan: scan.status },
    });
    if (scan.status === 'infected') {
      // The file is quarantined (row kept for the audit trail); the
      // caller must not treat this as a successful upload.
      res.status(422).json({
        data: {
          ...documentView(document),
          duplicate,
          quarantined: true,
          scan,
        },
      });
      return;
    }
    const autoProcessQueued =
      !duplicate && scan.status === 'clean'
        ? await enqueueDocumentProcess(req.user!.organization_id, document)
        : false;
    res.status(duplicate ? 200 : 201).json({
      data: { ...documentView(document), duplicate, scan, auto_process_queued: autoProcessQueued },
    });
  },
);

/** GET /v1/documents — list with filters. */
documentsRouter.get(
  '/',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const { page, perPage } = pagination(req);
    const { rows, total } = await listDocuments(req.user!.organization_id, {
      type: typeof req.query.type === 'string' ? req.query.type : undefined,
      load_id: typeof req.query.load_id === 'string' ? req.query.load_id : undefined,
      malware_scan_status:
        typeof req.query.malware_scan_status === 'string'
          ? req.query.malware_scan_status
          : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      page,
      perPage,
    });
    res.status(200).json({
      data: rows.map(documentView),
      pagination: { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) },
    });
  },
);

const retentionPolicySchema = z
  .object({
    document_type: z.string().min(1).max(50),
    retention_days: z.number().int().positive(),
    action: z.enum(['soft_delete', 'purge']),
  })
  .strict();

/** GET /v1/documents/retention-policies — list the org's policies. */
documentsRouter.get(
  '/retention-policies',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const policies = await listRetentionPolicies(req.user!.organization_id);
    res.status(200).json({ data: policies });
  },
);

/** POST /v1/documents/retention-policies — create or replace a policy. */
documentsRouter.post(
  '/retention-policies',
  requirePermission('documents:delete'),
  idempotency,
  validateBody(retentionPolicySchema),
  async (req: Request, res: Response) => {
    const policy = await createRetentionPolicy(
      req.user!.organization_id,
      req.user!.id,
      req.body.document_type as string,
      req.body.retention_days as number,
      req.body.action as 'soft_delete' | 'purge',
    );
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'document.retention_policy',
      subject_type: 'document_retention_policy',
      subject_id: policy.id,
      details: {
        document_type: policy.document_type,
        retention_days: policy.retention_days,
        action: policy.action,
      },
    });
    res.status(201).json({ data: policy });
  },
);

/** POST /v1/documents/retention/apply — apply policies to expired documents. */
documentsRouter.post(
  '/retention/apply',
  requirePermission('documents:delete'),
  idempotency,
  async (req: Request, res: Response) => {
    const result = await applyRetention(req.user!.organization_id);
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'document.retention_apply',
      details: {
        soft_deleted: result.soft_deleted.length,
        purged: result.purged.length,
      },
    });
    res.status(200).json({ data: result });
  },
);

// Literal sub-paths must be registered BEFORE '/:id': Express matches
// in registration order and would otherwise treat e.g.
// 'retention-policies' as a document id.
/** GET /v1/documents/:id — detail. */
documentsRouter.get(
  '/:id',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const doc = await getDocumentOr404(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: documentView(doc) });
  },
);

/** GET /v1/documents/:id/preview — inline bytes; clean scan required. */
documentsRouter.get(
  '/:id/preview',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const doc = await getDocumentOr404(req.user!.organization_id, req.params.id);
    assertProcessable(doc);
    const bytes = await getStorageBackend().get(doc.storage_key);
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'document.preview',
      subject_type: 'document',
      subject_id: doc.id,
    });
    res.set('Content-Type', doc.mime_type ?? 'application/octet-stream');
    res.set('Content-Disposition', `inline; filename="${doc.original_filename}"`);
    res.status(200).send(bytes);
  },
);

/** GET /v1/documents/:id/download — attachment bytes; clean scan required. */
documentsRouter.get(
  '/:id/download',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const doc = await getDocumentOr404(req.user!.organization_id, req.params.id);
    assertProcessable(doc);
    const bytes = await getStorageBackend().get(doc.storage_key);
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'document.download',
      subject_type: 'document',
      subject_id: doc.id,
    });
    res.set('Content-Type', doc.mime_type ?? 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="${doc.original_filename}"`);
    res.status(200).send(bytes);
  },
);

/** GET /v1/documents/:id/versions — version history, newest first. */
documentsRouter.get(
  '/:id/versions',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const versions = await listVersions(req.user!.organization_id, req.params.id);
    res.status(200).json({
      data: versions.map((v) => ({
        ...v,
        size_bytes: v.size_bytes == null ? null : Number(v.size_bytes),
      })),
    });
  },
);

/** POST /v1/documents/:id/versions — upload a revised file as a new version. */
documentsRouter.post(
  '/:id/versions',
  requirePermission('documents:upload'),
  uploadSingle('file'),
  async (req: Request, res: Response) => {
    const file = (req as Request & { file?: UploadedFile }).file;
    if (!file) throw validationError('A file is required (multipart field "file")');
    const fields = uploadFields.parse(req.body ?? {});
    const { document, scan } = await addVersion(
      req.user!.organization_id,
      req.params.id,
      req.user!.id,
      file.originalname,
      file.mimetype,
      file.buffer,
      fields.supersede_reason,
    );
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'document.version',
      subject_type: 'document',
      subject_id: document.id,
      details: { version: document.current_version, scan: scan.status },
    });
    if (scan.status === 'infected') {
      res.status(422).json({
        data: { ...documentView(document), quarantined: true, scan },
      });
      return;
    }
    const autoProcessQueued =
      scan.status === 'clean'
        ? await enqueueDocumentProcess(req.user!.organization_id, document)
        : false;
    res.status(201).json({
      data: { ...documentView(document), scan, auto_process_queued: autoProcessQueued },
    });
  },
);

const correctTypeSchema = z
  .object({
    type: z.enum(DOCUMENT_TYPES as unknown as [DocumentType, ...DocumentType[]]),
  })
  .strict();

/** POST /v1/documents/:id/classify — run the rules classifier. */
documentsRouter.post(
  '/:id/classify',
  requirePermission('documents:process'),
  idempotency,
  async (req: Request, res: Response) => {
    const { document, classification } = await classifyDocument(
      req.user!.organization_id,
      req.params.id,
      req.user!.id,
    );
    res.status(200).json({
      data: {
        document: documentView(document),
        classification: {
          type: classification.type,
          confidence: Number(classification.confidence),
          method: classification.method,
          signals: classification.signals,
          scores: classification.scores,
          secondary_types: classification.secondary_types,
          created_at: classification.created_at,
        },
      },
    });
  },
);

/** GET /v1/documents/:id/classifications — classification history. */
documentsRouter.get(
  '/:id/classifications',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const rows = await listClassifications(req.user!.organization_id, req.params.id);
    res.status(200).json({
      data: rows.map((r) => ({
        type: r.type,
        confidence: Number(r.confidence),
        method: r.method,
        signals: r.signals,
        scores: r.scores,
        secondary_types: r.secondary_types,
        previous_type: r.previous_type,
        created_at: r.created_at,
      })),
    });
  },
);

/** GET /v1/documents/:id/classification — latest classification, if any. */
documentsRouter.get(
  '/:id/classification',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const row = await getLatestClassification(req.user!.organization_id, req.params.id);
    if (!row) {
      res.status(200).json({ data: null });
      return;
    }
    res.status(200).json({
      data: {
        type: row.type,
        confidence: Number(row.confidence),
        method: row.method,
        signals: row.signals,
        scores: row.scores,
        secondary_types: row.secondary_types,
        previous_type: row.previous_type,
        created_at: row.created_at,
      },
    });
  },
);

/** PATCH /v1/documents/:id — manual type correction (human review). */
documentsRouter.patch(
  '/:id',
  requirePermission('documents:process'),
  idempotency,
  validateBody(correctTypeSchema),
  async (req: Request, res: Response) => {
    const { document, classification } = await correctDocumentType(
      req.user!.organization_id,
      req.params.id,
      req.user!.id,
      req.body.type as DocumentType,
    );
    res.status(200).json({
      data: {
        ...documentView(document),
        classification: {
          type: classification.type,
          confidence: Number(classification.confidence),
          method: classification.method,
        },
      },
    });
  },
);

/** POST /v1/documents/:id/extract — extract fields for the classified type. */
documentsRouter.post(
  '/:id/extract',
  requirePermission('documents:process'),
  idempotency,
  async (req: Request, res: Response) => {
    const { document, extraction } = await extractDocument(
      req.user!.organization_id,
      req.params.id,
      req.user!.id,
    );
    res.status(200).json({
      data: {
        document: documentView(document),
        extraction: {
          id: extraction.id,
          status: extraction.status,
          extracted_data: extraction.extracted_data,
          field_confidence: extraction.field_confidence,
          created_at: extraction.created_at,
        },
      },
    });
  },
);

/** GET /v1/documents/:id/extractions — extraction history. */
documentsRouter.get(
  '/:id/extractions',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const rows = await listExtractions(req.user!.organization_id, req.params.id);
    res.status(200).json({
      data: rows.map((r) => ({
        id: r.id,
        status: r.status,
        extracted_data: r.extracted_data,
        field_confidence: r.field_confidence,
        created_at: r.created_at,
      })),
    });
  },
);

/** GET /v1/documents/:id/extraction — latest extraction, if any. */
documentsRouter.get(
  '/:id/extraction',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const row = await getLatestExtraction(req.user!.organization_id, req.params.id);
    if (!row) {
      res.status(200).json({ data: null });
      return;
    }
    res.status(200).json({
      data: {
        id: row.id,
        status: row.status,
        extracted_data: row.extracted_data,
        field_confidence: row.field_confidence,
        created_at: row.created_at,
      },
    });
  },
);

/** POST /v1/documents/:id/match — match the document to a load by load number. */
documentsRouter.post(
  '/:id/match',
  requirePermission('documents:process'),
  idempotency,
  async (req: Request, res: Response) => {
    const { document, match, discrepancies } = await matchDocumentToLoad(
      req.user!.organization_id,
      req.params.id,
      req.user!.id,
    );
    if (match) {
      // A matched document closes the collection task that was waiting
      // for it (and resolves the linked discrepancy).
      await completeTasksForMatchedDocument(
        req.user!.organization_id,
        match.load_id,
        document.type,
        req.user!.id,
      );
    }
    res.status(200).json({
      data: {
        document: documentView(document),
        match: match
          ? {
              id: match.id,
              load_id: match.load_id,
              match_method: match.match_method,
              confidence: Number(match.confidence),
              created_at: match.created_at,
            }
          : null,
        discrepancies: discrepancies.map((d) => ({
          id: d.id,
          type: d.type,
          severity: d.severity,
          status: d.status,
          details: d.details,
          created_at: d.created_at,
        })),
      },
    });
  },
);

/** GET /v1/documents/:id/matches — match history for one document. */
documentsRouter.get(
  '/:id/matches',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const rows = await getDocumentMatches(req.user!.organization_id, req.params.id);
    res.status(200).json({
      data: rows.map((r) => ({
        id: r.id,
        load_id: r.load_id,
        match_method: r.match_method,
        confidence: Number(r.confidence),
        created_at: r.created_at,
      })),
    });
  },
);

/** DELETE /v1/documents/:id — soft delete. */
documentsRouter.delete(
  '/:id',
  requirePermission('documents:delete'),
  async (req: Request, res: Response) => {
    await softDeleteDocument(req.user!.organization_id, req.params.id);
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'document.delete',
      subject_type: 'document',
      subject_id: req.params.id,
    });
    res.status(200).json({ data: { id: req.params.id, deleted: true } });
  },
);

/** POST /v1/documents/:id/purge — hard purge (files + rows). */
documentsRouter.post(
  '/:id/purge',
  requirePermission('documents:delete'),
  idempotency,
  async (req: Request, res: Response) => {
    await purgeDocument(req.user!.organization_id, req.params.id);
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'document.purge',
      subject_type: 'document',
      subject_id: req.params.id,
    });
    res.status(200).json({ data: { id: req.params.id, purged: true } });
  },
);

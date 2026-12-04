import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { queryOne } from '../../db';
import { notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import {
  EmptyDocumentError,
  UnsupportedDocumentError,
  extractTextFromBuffer,
} from '../../services/documentText';
import { extractRateConfirmation } from '../../services/rateConExtractor';
import { processEmailMessage } from '../../services/loadIntakePipeline';
import { recordValidationExceptions, validateExtraction } from '../../services/loadValidation';

/**
 * Load intake (v0.4.1+): extract structured rate-confirmation fields from
 * a document and store the extraction. Extraction is deterministic and
 * rules-based (no LLM is configured); every field carries a confidence,
 * and embedded instructions in the document are flagged, never followed.
 * Validation (v0.4.2) and draft-load creation (v0.4.4) build on this.
 */

export const loadIntakeRouter = Router();

loadIntakeRouter.use(requireAuth, tenantContext, idempotency);

const extractSchema = z.object({
  document_id: z.string().uuid().optional(),
  filename: z.string().min(1).max(255).optional(),
  mime_type: z.string().min(1).max(100).optional(),
  content_base64: z.string().min(1).optional(),
  force: z.boolean().optional(),
});

loadIntakeRouter.post(
  '/extract',
  requirePermission('loads:create'),
  validateBody(extractSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof extractSchema>;
    const orgId = req.user!.organization_id;

    let documentId: string | null = null;
    let mimeType = body.mime_type ?? '';
    let filename = body.filename ?? 'document';
    let bytes: Buffer | null = null;

    if (body.document_id) {
      const doc = await queryOne<{
        id: string;
        mime_type: string | null;
        original_filename: string;
      }>(
        `SELECT id, mime_type, original_filename FROM documents
         WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
        [body.document_id, orgId],
      );
      if (!doc) throw notFound('Document not found');
      documentId = doc.id;
      mimeType = doc.mime_type ?? '';
      filename = doc.original_filename;
      const attachment = await queryOne<{ content: Buffer }>(
        `SELECT content FROM email_attachments WHERE document_id = $1 AND organization_id = $2`,
        [doc.id, orgId],
      );
      if (!attachment) {
        throw validationError(
          'No stored bytes for this document yet (uploads land in Phase 4). Extract from inline content instead.',
        );
      }
      bytes = attachment.content;
      if (!body.force) {
        const existing = await queryOne<{
          id: string;
          extracted_data: unknown;
          field_confidence: unknown;
          status: string;
        }>(
          `SELECT id, extracted_data, field_confidence, status FROM document_extractions
           WHERE document_id = $1 AND organization_id = $2 ORDER BY created_at DESC LIMIT 1`,
          [doc.id, orgId],
        );
        if (existing) {
          res.status(200).json({
            data: {
              extraction_id: existing.id,
              document_id: doc.id,
              extracted_data: existing.extracted_data,
              field_confidence: existing.field_confidence,
              status: existing.status,
              reused: true,
            },
          });
          return;
        }
      }
    } else {
      if (!body.content_base64 || !mimeType) {
        throw validationError('Provide document_id or inline content_base64 with mime_type');
      }
      bytes = Buffer.from(body.content_base64, 'base64');
    }

    let normalizedText: string;
    let method: string;
    try {
      const extracted = await extractTextFromBuffer(mimeType, bytes);
      normalizedText = extracted.normalizedText;
      method = extracted.method;
    } catch (err) {
      if (err instanceof UnsupportedDocumentError) {
        throw validationError(
          `Unsupported attachment type: ${err.mimeType}. Supported: PDF, plain text, PNG/JPEG/TIFF/BMP images.`,
        );
      }
      if (err instanceof EmptyDocumentError) {
        throw validationError(
          'No readable text was extracted from the document (blank page, damaged file, or unreadable image).',
        );
      }
      throw err;
    }

    const extraction = extractRateConfirmation(normalizedText);
    const status =
      extraction.suspicious_content || extraction.overall_confidence < 0.7
        ? 'needs_review'
        : 'pending';
    const sha256 = createHash('sha256').update(bytes).digest('hex');

    let extractionId: string | null = null;
    if (documentId) {
      const inserted = await queryOne<{ id: string }>(
        `INSERT INTO document_extractions
           (organization_id, document_id, extracted_data, field_confidence, status)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [
          orgId,
          documentId,
          JSON.stringify({
            ...extraction.fields,
            _meta: {
              method,
              suspicious_content: extraction.suspicious_content,
              suspicious_matches: extraction.suspicious_matches,
              overall_confidence: extraction.overall_confidence,
              source_text_chars: extraction.source_text_chars,
              source_sha256: sha256,
            },
          }),
          JSON.stringify(extraction.field_confidence),
          status,
        ],
      );
      extractionId = inserted!.id;
      await audit({
        organization_id: orgId,
        user_id: req.user!.id,
        actor_type: 'user',
        actor_id: req.user!.id,
        action: 'document.extracted',
        subject_type: 'document',
        subject_id: documentId,
        details: {
          extraction_id: extractionId,
          method,
          overall_confidence: extraction.overall_confidence,
          suspicious_content: extraction.suspicious_content,
          filename,
        },
        ip_address: req.ip,
      });
    }

    res.status(200).json({
      data: {
        extraction_id: extractionId,
        document_id: documentId,
        filename,
        mime_type: mimeType,
        extraction_method: method,
        extracted_data: extraction.fields,
        field_confidence: extraction.field_confidence,
        overall_confidence: extraction.overall_confidence,
        suspicious_content: extraction.suspicious_content,
        suspicious_matches: extraction.suspicious_matches,
        status,
        reused: false,
      },
    });
  },
);

// --- Validation (v0.4.2) ---

const validateSchema = z.object({
  fields: z.record(z.unknown()),
  field_confidence: z.record(z.number()).optional(),
  overall_confidence: z.number().min(0).max(1).optional(),
  suspicious_content: z.boolean().optional(),
  suspicious_matches: z.array(z.string()).optional(),
  document_id: z.string().uuid().optional(),
  document_sha256: z.string().length(64).optional(),
  record_exceptions: z.boolean().optional(),
});

loadIntakeRouter.post(
  '/validate',
  requirePermission('loads:create'),
  validateBody(validateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof validateSchema>;
    const result = await validateExtraction({
      organization_id: req.user!.organization_id,
      fields: body.fields,
      field_confidence: body.field_confidence,
      overall_confidence: body.overall_confidence,
      suspicious_content: body.suspicious_content,
      suspicious_matches: body.suspicious_matches,
      document_id: body.document_id,
      document_sha256: body.document_sha256,
    });
    let exceptionIds: string[] = [];
    if (body.record_exceptions && result.issues.length > 0) {
      exceptionIds = await recordValidationExceptions(req.user!.organization_id, result, {
        document_id: body.document_id,
      });
      await audit({
        organization_id: req.user!.organization_id,
        user_id: req.user!.id,
        actor_type: 'user',
        actor_id: req.user!.id,
        action: 'load.validation_exceptions_recorded',
        subject_type: 'document',
        subject_id: body.document_id ?? null,
        details: { issue_codes: result.issues.map((i) => i.code), exception_ids: exceptionIds },
        ip_address: req.ip,
      });
    }
    res.status(200).json({ data: { ...result, exception_ids: exceptionIds } });
  },
);

// --- Pipeline (v0.4.4): process one synced email message end to end ---

loadIntakeRouter.post(
  '/process/:messageId',
  requirePermission('loads:create'),
  async (req: Request, res: Response) => {
    const result = await processEmailMessage(req.user!.organization_id, req.params.messageId, {
      user_id: req.user!.id,
      actor_type: 'user',
    });
    res.status(200).json({ data: result });
  },
);

import { query } from '../db';
import { rateConfirmationFieldsSchema, type RateConfirmationFields } from './rateConExtractor';

/**
 * Load validation (v0.4.2).
 *
 * Pure checks over an extraction, plus the database checks that need a
 * live Postgres: duplicate loads (same load number in the organization)
 * and duplicate documents (same SHA-256). Nothing here invents data:
 * a failed check produces an issue with a code, never a corrected
 * value. The pipeline (v0.4.4) turns issues into exception rows and
 * routes the draft to human review; this module only reports.
 */

export type ValidationOutcome = 'valid' | 'needs_review' | 'invalid';

export interface ValidationIssue {
  field: string;
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface DuplicateLoad {
  id: string;
  load_number: string | null;
  status: string;
  broker_name: string | null;
}

export interface ValidationResult {
  outcome: ValidationOutcome;
  issues: ValidationIssue[];
  missing_required_fields: string[];
  missing_recommended_fields: string[];
  duplicate_loads: DuplicateLoad[];
  duplicate_document: boolean;
  overall_confidence: number;
}

export const REQUIRED_FIELDS: Array<keyof RateConfirmationFields> = [
  'broker_name',
  'load_number',
  'pickup_city',
  'pickup_state',
  'pickup_date',
  'delivery_city',
  'delivery_state',
  'delivery_date',
  'total_rate_cents',
];

export const RECOMMENDED_FIELDS: Array<keyof RateConfirmationFields> = [
  'commodity',
  'weight_lbs',
  'pieces',
  'equipment_type',
  'payment_terms_days',
];

function isRealDate(raw: string | null): boolean {
  if (!raw) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return false;
  const date = new Date(`${raw}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) &&
    date.getUTCFullYear() === Number(match[1]) &&
    date.getUTCMonth() + 1 === Number(match[2]) &&
    date.getUTCDate() === Number(match[3])
  );
}

export interface ValidationInput {
  organization_id: string;
  fields: unknown;
  field_confidence?: Record<string, number>;
  overall_confidence?: number;
  suspicious_content?: boolean;
  suspicious_matches?: string[];
  document_id?: string;
  document_sha256?: string;
}

export async function validateExtraction(input: ValidationInput): Promise<ValidationResult> {
  const issues: ValidationIssue[] = [];
  const missingRequired: string[] = [];
  const missingRecommended: string[] = [];

  const parsed = rateConfirmationFieldsSchema.safeParse(input.fields);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push({
        field: issue.path.join('.') || '*',
        code: 'invalid_format',
        message: issue.message,
        severity: 'error',
      });
    }
    return {
      outcome: 'invalid',
      issues,
      missing_required_fields: missingRequired,
      missing_recommended_fields: missingRecommended,
      duplicate_loads: [],
      duplicate_document: false,
      overall_confidence: input.overall_confidence ?? 0,
    };
  }
  const fields = parsed.data;

  for (const key of REQUIRED_FIELDS) {
    if (fields[key] === null || fields[key] === undefined) {
      missingRequired.push(key);
      issues.push({
        field: key,
        code: 'missing_field',
        message: `Required field ${key} was not extracted`,
        severity: 'error',
      });
    }
  }
  for (const key of RECOMMENDED_FIELDS) {
    if (fields[key] === null || fields[key] === undefined) {
      missingRecommended.push(key);
      issues.push({
        field: key,
        code: 'missing_information',
        message: `Recommended field ${key} was not extracted; a human should confirm it`,
        severity: 'warning',
      });
    }
  }

  // Date values must be real calendar dates, not just well-formed strings.
  for (const key of ['pickup_date', 'delivery_date'] as const) {
    const value = fields[key];
    if (value !== null && !isRealDate(value)) {
      issues.push({
        field: key,
        code: 'invalid_format',
        message: `${key} is not a real calendar date: ${value}`,
        severity: 'error',
      });
    }
  }
  if (
    fields.pickup_date !== null &&
    fields.delivery_date !== null &&
    isRealDate(fields.pickup_date) &&
    isRealDate(fields.delivery_date) &&
    fields.delivery_date < fields.pickup_date
  ) {
    issues.push({
      field: 'delivery_date',
      code: 'inconsistent_dates',
      message: `Delivery date ${fields.delivery_date} is before pickup date ${fields.pickup_date}`,
      severity: 'error',
    });
  }

  // Rate arithmetic: components must add up to the total when all are present.
  const lineHaul = fields.line_haul_cents;
  const fuel = fields.fuel_surcharge_cents ?? 0;
  const accessorial = fields.accessorial_cents ?? 0;
  const total = fields.total_rate_cents;
  if (lineHaul !== null && total !== null && lineHaul + fuel + accessorial !== total) {
    issues.push({
      field: 'total_rate_cents',
      code: 'rate_mismatch',
      message: `Line haul (${lineHaul}) + fuel (${fuel}) + accessorial (${accessorial}) = ${lineHaul + fuel + accessorial}, not total (${total})`,
      severity: 'error',
    });
  }

  // Low-confidence fields need a human look even when present.
  const confidence = input.field_confidence ?? {};
  for (const [key, value] of Object.entries(confidence)) {
    if (value < 0.8 && (fields as Record<string, unknown>)[key] !== null) {
      issues.push({
        field: key,
        code: 'low_confidence',
        message: `Field ${key} was extracted with low confidence (${value}); verify it before approving`,
        severity: 'warning',
      });
    }
  }

  if (input.suspicious_content) {
    issues.push({
      field: '*',
      code: 'suspicious_content',
      message: `Document contains embedded instructions (${(input.suspicious_matches ?? []).join(', ')}); treated as data only`,
      severity: 'error',
    });
  }

  // Duplicate load: same load number already exists in this organization.
  // A revised rate confirmation for the same load is a real case, so this
  // is a review flag, not a rejection — a human decides.
  let duplicateLoads: DuplicateLoad[] = [];
  if (fields.load_number !== null) {
    duplicateLoads = await query<DuplicateLoad>(
      `SELECT l.id, l.load_number, l.status, b.name AS broker_name
       FROM loads l LEFT JOIN brokers b ON b.id = l.broker_id
       WHERE l.organization_id = $1 AND l.load_number = $2 AND l.deleted_at IS NULL
       ORDER BY l.created_at DESC`,
      [input.organization_id, fields.load_number],
    );
    if (duplicateLoads.length > 0) {
      issues.push({
        field: 'load_number',
        code: 'duplicate_candidate',
        message: `Load number ${fields.load_number} already exists (${duplicateLoads.length} load(s), most recent status: ${duplicateLoads[0].status})`,
        severity: 'warning',
      });
    }
  }

  // Duplicate document: same file bytes already stored for this organization.
  let duplicateDocument = false;
  if (input.document_sha256) {
    const existing = await query<{ id: string }>(
      `SELECT id FROM documents WHERE organization_id = $1 AND sha256 = $2 AND deleted_at IS NULL LIMIT 1`,
      [input.organization_id, input.document_sha256],
    );
    duplicateDocument = existing.length > 0;
    if (duplicateDocument && input.document_id) {
      const sameDoc = existing[0].id === input.document_id;
      if (!sameDoc) {
        issues.push({
          field: '*',
          code: 'duplicate_document',
          message: 'A document with the same content hash was already stored for this organization',
          severity: 'warning',
        });
      } else {
        duplicateDocument = false;
      }
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  const hasMissingRequired = missingRequired.length > 0;
  const outcome: ValidationOutcome = hasMissingRequired
    ? 'invalid'
    : hasError || issues.length > 0
      ? 'needs_review'
      : 'valid';

  return {
    outcome,
    issues,
    missing_required_fields: missingRequired,
    missing_recommended_fields: missingRecommended,
    duplicate_loads: duplicateLoads,
    duplicate_document: duplicateDocument,
    overall_confidence: input.overall_confidence ?? 0,
  };
}

/** Map a validation issue onto the exceptions table (v0.4.2). */
export function exceptionTypeFor(code: string): string {
  switch (code) {
    case 'missing_field':
    case 'missing_information':
      return 'missing_field';
    case 'duplicate_candidate':
    case 'duplicate_document':
      return 'duplicate_candidate';
    case 'rate_mismatch':
    case 'inconsistent_dates':
    case 'invalid_format':
    case 'suspicious_content':
      return 'document_mismatch';
    default:
      return 'document_mismatch';
  }
}

export async function recordValidationExceptions(
  organizationId: string,
  result: ValidationResult,
  context: { document_id?: string; load_id?: string; workflow_execution_id?: string },
): Promise<string[]> {
  const ids: string[] = [];
  for (const issue of result.issues) {
    const inserted = await query<{ id: string }>(
      `INSERT INTO exceptions
         (organization_id, load_id, document_id, workflow_execution_id, type, severity, status, title, detail)
       VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8) RETURNING id`,
      [
        organizationId,
        context.load_id ?? null,
        context.document_id ?? null,
        context.workflow_execution_id ?? null,
        exceptionTypeFor(issue.code),
        issue.severity === 'error' ? 'high' : 'medium',
        `Load validation: ${issue.code} (${issue.field})`,
        JSON.stringify({ code: issue.code, field: issue.field, message: issue.message }),
      ],
    );
    ids.push(inserted[0].id);
  }
  return ids;
}

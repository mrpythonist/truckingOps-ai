import { z } from 'zod';
import {
  detectSuspiciousContent,
  lineValue,
  moneyToCents,
  parseDateAfter,
  parseStop,
  validTime,
} from './extractionShared';
import { extractRateConfirmation, type RateConfirmationExtraction } from './rateConExtractor';

/**
 * Document field extraction (v0.5.2): deterministic rules per document
 * type, mirroring the rate-confirmation extractor (v0.4.1). No LLM is
 * called; every field carries a confidence, and a value that cannot be
 * parsed is left null and reported missing — never guessed.
 *
 * Shared helpers (money, dates, stops, suspicious content) live in
 * extractionShared.ts. The rate-confirmation type reuses
 * extractRateConfirmation directly; the other six types are defined
 * here.
 */

export interface DocumentExtractionResult {
  fields: Record<string, unknown>;
  field_confidence: Record<string, number>;
  overall_confidence: number;
  suspicious_content: boolean;
  suspicious_matches: string[];
  extraction_method: 'rules';
  source_text_chars: number;
}

export type ExtractableType =
  | 'rate_confirmation'
  | 'bol'
  | 'pod'
  | 'invoice'
  | 'lumper_receipt'
  | 'scale_ticket'
  | 'detention_approval';

function finish(
  fields: Record<string, unknown>,
  confidence: Record<string, number>,
  rawText: string,
): DocumentExtractionResult {
  const keys = Object.keys(fields);
  const total = keys.reduce((sum, key) => sum + (confidence[key] ?? 0), 0);
  const suspiciousMatches = detectSuspiciousContent(rawText);
  return {
    fields,
    field_confidence: confidence,
    overall_confidence: Math.round((total / Math.max(1, keys.length)) * 100) / 100,
    suspicious_content: suspiciousMatches.length > 0,
    suspicious_matches: suspiciousMatches,
    extraction_method: 'rules',
    source_text_chars: rawText.length,
  };
}

function loadNumber(text: string): string | null {
  return lineValue(text, /load\s*(?:number|no\.?|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})/i);
}

/** "Name, City, ST" -> { name, city, state }; "City, ST" -> { city, state }. */
function parsePartyLine(line: string | null): {
  name: string | null;
  city: string | null;
  state: string | null;
} {
  if (!line) return { name: null, city: null, state: null };
  const parts = line
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  // The state is the leading two-letter token of the last part, so OCR
  // junk after it ("GA : :") does not void the whole stop. A longer
  // token ("GAA") is not a state: \b stops it.
  const stateMatch = parts.length >= 2 ? /^([A-Z]{2})\b/.exec(parts[parts.length - 1]) : null;
  if (stateMatch) {
    const state = stateMatch[1];
    const city = parts[parts.length - 2] ?? null;
    const name = parts.length > 2 ? parts.slice(0, -2).join(', ') : null;
    return { name, city, state };
  }
  return { name: line, city: null, state: null };
}

/** A signature counts only when the line carries a real mark, not a blank form line. */
function signaturePresent(text: string, label: RegExp): boolean {
  const value = lineValue(text, label);
  if (!value) return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !/^[_.\s-]+$/.test(trimmed);
}

const bolFieldsSchema = z.object({
  bol_number: z.string().min(1).max(50).nullable(),
  shipper_name: z.string().min(1).max(200).nullable(),
  consignee_name: z.string().min(1).max(200).nullable(),
  load_number: z.string().min(1).max(50).nullable(),
  pickup_city: z.string().min(1).max(100).nullable(),
  pickup_state: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable(),
  pickup_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  delivery_city: z.string().min(1).max(100).nullable(),
  delivery_state: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable(),
  delivery_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  commodity: z.string().min(1).max(200).nullable(),
  weight_lbs: z.number().int().positive().nullable(),
  pieces: z.number().int().positive().nullable(),
  trailer_number: z.string().min(1).max(50).nullable(),
  seal_number: z.string().min(1).max(50).nullable(),
  freight_charges_cents: z.number().int().nonnegative().nullable(),
  shipper_signature_present: z.boolean(),
});

export function extractBol(rawText: string): DocumentExtractionResult {
  const text = rawText.replace(/\bIbs\b/g, 'lbs');
  const confidence: Record<string, number> = {};
  const fields: Record<string, unknown> = {
    bol_number: null,
    shipper_name: null,
    consignee_name: null,
    load_number: null,
    pickup_city: null,
    pickup_state: null,
    pickup_date: null,
    delivery_city: null,
    delivery_state: null,
    delivery_date: null,
    commodity: null,
    weight_lbs: null,
    pieces: null,
    trailer_number: null,
    seal_number: null,
    freight_charges_cents: null,
    shipper_signature_present: false,
  };
  const set = (key: string, value: unknown, conf: number): void => {
    if (value === null || value === undefined || value === '') return;
    fields[key] = value;
    confidence[key] = conf;
  };

  set(
    'bol_number',
    lineValue(text, /bol\s*(?:number|no\.?|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})/i),
    1,
  );
  const shipper = parsePartyLine(lineValue(text, /^shipper\s*:?\s*(.+)$/im));
  set('shipper_name', shipper.name ?? lineValue(text, /^shipper\s*:?\s*(.+)$/im), 0.9);
  const consignee = parsePartyLine(lineValue(text, /^consignee\s*:?\s*(.+)$/im));
  set('consignee_name', consignee.name ?? lineValue(text, /^consignee\s*:?\s*(.+)$/im), 0.9);
  set('load_number', loadNumber(text), 1);
  const pickup = parseStop(text, /pick\s*up/i);
  set('pickup_city', pickup.city, 1);
  set('pickup_state', pickup.state, 1);
  set('pickup_date', pickup.date, pickup.date ? 1 : 0);
  const delivery = parseStop(text, /deliver(?:y| to)?/i);
  set('delivery_city', delivery.city, 1);
  set('delivery_state', delivery.state, 1);
  set('delivery_date', delivery.date, delivery.date ? 1 : 0);
  set('commodity', lineValue(text, /^commodity\s*:?\s*(.+)$/im), 1);
  const weightRaw = lineValue(text, /weight\s*:?\s*([\d,]+)\s*lbs?/i);
  set('weight_lbs', weightRaw ? Number(weightRaw.replace(/,/g, '')) : null, 1);
  const piecesRaw = lineValue(text, /pieces\s*:?\s*(\d+)/i);
  set('pieces', piecesRaw ? Number(piecesRaw) : null, 1);
  set('trailer_number', lineValue(text, /trailer\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})/i), 1);
  set('seal_number', lineValue(text, /seal\s*#?\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})/i), 1);
  set(
    'freight_charges_cents',
    moneyToCents(lineValue(text, /freight charges\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)/i) ?? undefined),
    1,
  );
  fields.shipper_signature_present = signaturePresent(text, /shipper signature\s*:?\s*(.+)$/im);
  confidence.shipper_signature_present = 1;

  bolFieldsSchema.parse(fields);
  return finish(fields, confidence, rawText);
}

const podFieldsSchema = z.object({
  bol_number: z.string().min(1).max(50).nullable(),
  load_number: z.string().min(1).max(50).nullable(),
  delivery_city: z.string().min(1).max(100).nullable(),
  delivery_state: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable(),
  delivery_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  delivery_time: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable(),
  receiver_name: z.string().min(1).max(200).nullable(),
  signature_present: z.boolean(),
  condition: z.string().min(1).max(500).nullable(),
  pieces_received: z.number().int().positive().nullable(),
});

export function extractPod(rawText: string): DocumentExtractionResult {
  const text = rawText.replace(/\bIbs\b/g, 'lbs');
  const confidence: Record<string, number> = {};
  const fields: Record<string, unknown> = {
    bol_number: null,
    load_number: null,
    delivery_city: null,
    delivery_state: null,
    delivery_date: null,
    delivery_time: null,
    receiver_name: null,
    signature_present: false,
    condition: null,
    pieces_received: null,
  };
  const set = (key: string, value: unknown, conf: number): void => {
    if (value === null || value === undefined || value === '') return;
    fields[key] = value;
    confidence[key] = conf;
  };

  set(
    'bol_number',
    lineValue(text, /bol\s*(?:number|no\.?|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})/i),
    1,
  );
  set('load_number', loadNumber(text), 1);
  const deliveredTo = parsePartyLine(lineValue(text, /^delivered to\s*:?\s*(.+)$/im));
  set('delivery_city', deliveredTo.city, 0.9);
  set('delivery_state', deliveredTo.state, 0.9);
  set('delivery_date', parseDateAfter(text, /delivered on/i), 1);
  const timeRaw = lineValue(text, /delivered on[^\n]*?(\d{1,2}:\d{2})/i);
  set('delivery_time', validTime(timeRaw ?? undefined), timeRaw ? 0.9 : 0);
  set('receiver_name', lineValue(text, /^received by\s*:?\s*(.+)$/im), 1);
  fields.signature_present = signaturePresent(text, /receiver signature\s*:?\s*(.+)$/im);
  confidence.signature_present = 1;
  set('condition', lineValue(text, /^condition\s*:?\s*(.+)$/im), 1);
  const piecesRaw = lineValue(text, /pieces received\s*:?\s*(\d+)/i);
  set('pieces_received', piecesRaw ? Number(piecesRaw) : null, 1);

  podFieldsSchema.parse(fields);
  return finish(fields, confidence, rawText);
}

const invoiceFieldsSchema = z.object({
  invoice_number: z.string().min(1).max(50).nullable(),
  invoice_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  bill_to: z.string().min(1).max(200).nullable(),
  load_number: z.string().min(1).max(50).nullable(),
  amount_due_cents: z.number().int().nonnegative().nullable(),
  line_haul_cents: z.number().int().nonnegative().nullable(),
  fuel_surcharge_cents: z.number().int().nonnegative().nullable(),
  payment_terms_days: z.number().int().nonnegative().nullable(),
  remit_to: z.string().min(1).max(200).nullable(),
});

export function extractInvoice(rawText: string): DocumentExtractionResult {
  const text = rawText;
  const confidence: Record<string, number> = {};
  const fields: Record<string, unknown> = {
    invoice_number: null,
    invoice_date: null,
    bill_to: null,
    load_number: null,
    amount_due_cents: null,
    line_haul_cents: null,
    fuel_surcharge_cents: null,
    payment_terms_days: null,
    remit_to: null,
  };
  const set = (key: string, value: unknown, conf: number): void => {
    if (value === null || value === undefined || value === '') return;
    fields[key] = value;
    confidence[key] = conf;
  };

  set(
    'invoice_number',
    lineValue(text, /invoice\s*(?:#|number|no\.?)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})/i),
    1,
  );
  set('invoice_date', parseDateAfter(text, /invoice date/i), 1);
  set('bill_to', lineValue(text, /^bill to\s*:?\s*(.+)$/im), 1);
  set('load_number', loadNumber(text), 1);
  set(
    'amount_due_cents',
    moneyToCents(lineValue(text, /amount due\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)/i) ?? undefined),
    1,
  );
  set(
    'line_haul_cents',
    moneyToCents(lineValue(text, /line\s*haul\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)/i) ?? undefined),
    1,
  );
  set(
    'fuel_surcharge_cents',
    moneyToCents(
      lineValue(text, /fuel\s*surcharge\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)/i) ?? undefined,
    ),
    1,
  );
  const termsRaw = lineValue(text, /payment terms\s*:?\s*net\s*(\d+)/i);
  set('payment_terms_days', termsRaw ? Number(termsRaw) : null, 1);
  set('remit_to', lineValue(text, /^remit payment to\s*:?\s*(.+)$/im), 1);

  invoiceFieldsSchema.parse(fields);
  return finish(fields, confidence, rawText);
}

const lumperFieldsSchema = z.object({
  receipt_number: z.string().min(1).max(50).nullable(),
  load_number: z.string().min(1).max(50).nullable(),
  amount_cents: z.number().int().nonnegative().nullable(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  location: z.string().min(1).max(200).nullable(),
  paid_by: z.string().min(1).max(200).nullable(),
});

export function extractLumperReceipt(rawText: string): DocumentExtractionResult {
  const text = rawText;
  const confidence: Record<string, number> = {};
  const fields: Record<string, unknown> = {
    receipt_number: null,
    load_number: null,
    amount_cents: null,
    date: null,
    location: null,
    paid_by: null,
  };
  const set = (key: string, value: unknown, conf: number): void => {
    if (value === null || value === undefined || value === '') return;
    fields[key] = value;
    confidence[key] = conf;
  };

  set(
    'receipt_number',
    lineValue(text, /receipt\s*(?:#|number|no\.?)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})/i),
    1,
  );
  set('load_number', loadNumber(text), 1);
  set(
    'amount_cents',
    moneyToCents(lineValue(text, /lumper fee\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)/i) ?? undefined),
    1,
  );
  set('date', parseDateAfter(text, /date/i), 1);
  set('location', lineValue(text, /unloading[^\\n]*?at\s+(.+)$/im), 0.9);
  set('paid_by', lineValue(text, /^paid by\s*:?\s*(.+)$/im), 1);

  lumperFieldsSchema.parse(fields);
  return finish(fields, confidence, rawText);
}

const scaleFieldsSchema = z.object({
  ticket_number: z.string().min(1).max(50).nullable(),
  gross_weight_lbs: z.number().int().positive().nullable(),
  tare_weight_lbs: z.number().int().positive().nullable(),
  net_weight_lbs: z.number().int().positive().nullable(),
  load_number: z.string().min(1).max(50).nullable(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  weighmaster: z.string().min(1).max(200).nullable(),
  location: z.string().min(1).max(200).nullable(),
});

export function extractScaleTicket(rawText: string): DocumentExtractionResult {
  const text = rawText;
  const confidence: Record<string, number> = {};
  const fields: Record<string, unknown> = {
    ticket_number: null,
    gross_weight_lbs: null,
    tare_weight_lbs: null,
    net_weight_lbs: null,
    load_number: null,
    date: null,
    weighmaster: null,
    location: null,
  };
  const set = (key: string, value: unknown, conf: number): void => {
    if (value === null || value === undefined || value === '') return;
    fields[key] = value;
    confidence[key] = conf;
  };

  set(
    'ticket_number',
    lineValue(text, /ticket\s*(?:#|number|no\.?)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})/i),
    1,
  );
  const weight = (label: string): number | null => {
    const raw = lineValue(text, new RegExp(`${label}\\s*:?\\s*([\\d,]+)\\s*lbs?`, 'i'));
    return raw ? Number(raw.replace(/,/g, '')) : null;
  };
  set('gross_weight_lbs', weight('gross weight'), 1);
  set('tare_weight_lbs', weight('tare weight'), 1);
  set('net_weight_lbs', weight('net weight'), 1);
  set('load_number', loadNumber(text), 1);
  set('date', parseDateAfter(text, /date/i), 1);
  set('weighmaster', lineValue(text, /^weighmaster\s*:?\s*(.+)$/im), 1);
  set('location', lineValue(text, /^certified scale\s*:?\s*(.+)$/im), 1);

  scaleFieldsSchema.parse(fields);
  return finish(fields, confidence, rawText);
}

const detentionFieldsSchema = z.object({
  load_number: z.string().min(1).max(50).nullable(),
  amount_cents: z.number().int().nonnegative().nullable(),
  waiting_hours: z.number().positive().nullable(),
  approved_by: z.string().min(1).max(200).nullable(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
});

export function extractDetentionApproval(rawText: string): DocumentExtractionResult {
  const text = rawText;
  const confidence: Record<string, number> = {};
  const fields: Record<string, unknown> = {
    load_number: null,
    amount_cents: null,
    waiting_hours: null,
    approved_by: null,
    date: null,
  };
  const set = (key: string, value: unknown, conf: number): void => {
    if (value === null || value === undefined || value === '') return;
    fields[key] = value;
    confidence[key] = conf;
  };

  set('load_number', loadNumber(text), 1);
  set(
    'amount_cents',
    moneyToCents(lineValue(text, /detention pay\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)/i) ?? undefined),
    1,
  );
  const hoursRaw = lineValue(text, /waiting time\s*:?\s*(\d+(?:\.\d+)?)\s*hours?/i);
  set('waiting_hours', hoursRaw ? Number(hoursRaw) : null, 1);
  set('approved_by', lineValue(text, /^approved by\s*:?\s*(.+)$/im), 1);
  set('date', parseDateAfter(text, /date/i), 1);

  detentionFieldsSchema.parse(fields);
  return finish(fields, confidence, rawText);
}

/** Dispatch to the extractor for the document's classified type. */
export function extractDocumentFields(
  type: ExtractableType,
  rawText: string,
): DocumentExtractionResult | RateConfirmationExtraction {
  switch (type) {
    case 'rate_confirmation':
      return extractRateConfirmation(rawText);
    case 'bol':
      return extractBol(rawText);
    case 'pod':
      return extractPod(rawText);
    case 'invoice':
      return extractInvoice(rawText);
    case 'lumper_receipt':
      return extractLumperReceipt(rawText);
    case 'scale_ticket':
      return extractScaleTicket(rawText);
    case 'detention_approval':
      return extractDetentionApproval(rawText);
  }
}

/** Required fields per type: missing ones send the extraction to human review. */
export const REQUIRED_DOCUMENT_FIELDS: Record<ExtractableType, string[]> = {
  rate_confirmation: [
    'broker_name',
    'load_number',
    'pickup_city',
    'pickup_state',
    'pickup_date',
    'delivery_city',
    'delivery_state',
    'delivery_date',
    'total_rate_cents',
  ],
  bol: [
    'bol_number',
    'shipper_name',
    'consignee_name',
    'load_number',
    'pickup_date',
    'delivery_date',
  ],
  pod: ['load_number', 'delivery_date', 'receiver_name'],
  invoice: ['invoice_number', 'invoice_date', 'bill_to', 'load_number', 'amount_due_cents'],
  lumper_receipt: ['load_number', 'amount_cents', 'date'],
  scale_ticket: ['gross_weight_lbs', 'tare_weight_lbs', 'net_weight_lbs', 'load_number', 'date'],
  detention_approval: ['load_number', 'amount_cents', 'date'],
};

export interface DocumentValidationIssue {
  field: string;
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface DocumentValidationResult {
  outcome: 'valid' | 'needs_review' | 'invalid';
  issues: DocumentValidationIssue[];
  missing_required_fields: string[];
}

/**
 * Validate an extraction: required fields, cross-field consistency.
 * Nothing is corrected here — a failed check is an issue for a human.
 * `invalid` means nothing usable was extracted at all; anything else
 * with issues is `needs_review`.
 */
export function validateDocumentExtraction(
  type: ExtractableType,
  fields: Record<string, unknown>,
): DocumentValidationResult {
  const issues: DocumentValidationIssue[] = [];
  const required = REQUIRED_DOCUMENT_FIELDS[type];
  const missing = required.filter(
    (f) => fields[f] === null || fields[f] === undefined || fields[f] === '',
  );
  for (const field of missing) {
    issues.push({
      field,
      code: 'missing_required_field',
      message: `Required field ${field} was not found in the document`,
      severity: 'error',
    });
  }

  // A POD without a signature is not proof of anything: flag it, never
  // treat the delivery as confirmed.
  if (type === 'pod' && fields.signature_present === false) {
    issues.push({
      field: 'signature_present',
      code: 'missing_signature',
      message: 'No delivery signature was found on the POD',
      severity: 'error',
    });
  }

  // Scale weights must reconcile: gross - tare == net.
  if (type === 'scale_ticket') {
    const gross = fields.gross_weight_lbs as number | null;
    const tare = fields.tare_weight_lbs as number | null;
    const net = fields.net_weight_lbs as number | null;
    if (gross !== null && tare !== null && net !== null && gross - tare !== net) {
      issues.push({
        field: 'net_weight_lbs',
        code: 'weight_mismatch',
        message: `Gross (${gross}) minus tare (${tare}) is ${gross - tare}, not the stated net (${net})`,
        severity: 'error',
      });
    }
  }

  // Invoice arithmetic: line haul + fuel surcharge should equal the
  // amount due; a mismatch is a warning (other charges may apply).
  if (type === 'invoice') {
    const lineHaul = fields.line_haul_cents as number | null;
    const fsc = fields.fuel_surcharge_cents as number | null;
    const due = fields.amount_due_cents as number | null;
    if (lineHaul !== null && fsc !== null && due !== null && lineHaul + fsc !== due) {
      issues.push({
        field: 'amount_due_cents',
        code: 'amount_mismatch',
        message: `Line haul (${lineHaul}) + fuel surcharge (${fsc}) is ${lineHaul + fsc}, not the amount due (${due})`,
        severity: 'warning',
      });
    }
  }

  const extractedCount = Object.values(fields).filter(
    (v) => v !== null && v !== undefined && v !== '' && v !== false,
  ).length;
  const outcome = extractedCount === 0 ? 'invalid' : issues.length > 0 ? 'needs_review' : 'valid';
  return { outcome, issues, missing_required_fields: missing };
}

import { z } from 'zod';

/**
 * Deterministic rules-based rate-confirmation extraction (v0.4.1).
 *
 * No LLM is called: there is no API key on this VM, and extraction must be
 * measurable, so fields are pulled with labelled regexes and every field
 * carries a confidence. The extractor never executes instructions found
 * in the document: embedded instruction patterns are flagged in
 * `suspicious_content` and the text is treated as data only.
 *
 * The same patterns are mirrored in the Python agent service
 * (apps/agents/load_intake/extractor.py); keep the two in sync and test
 * both against tests/fixtures/expected.json.
 */

export interface RateConfirmationFields {
  broker_name: string | null;
  load_number: string | null;
  rate_con_number: string | null;
  pickup_city: string | null;
  pickup_state: string | null;
  pickup_date: string | null;
  pickup_time: string | null;
  delivery_city: string | null;
  delivery_state: string | null;
  delivery_date: string | null;
  delivery_time: string | null;
  line_haul_cents: number | null;
  fuel_surcharge_cents: number | null;
  accessorial_cents: number | null;
  total_rate_cents: number | null;
  commodity: string | null;
  weight_lbs: number | null;
  pieces: number | null;
  equipment_type: string | null;
  special_instructions: string | null;
  payment_terms_days: number | null;
}

export interface RateConfirmationExtraction {
  fields: RateConfirmationFields;
  field_confidence: Record<string, number>;
  overall_confidence: number;
  suspicious_content: boolean;
  suspicious_matches: string[];
  extraction_method: 'rules';
  source_text_chars: number;
}

export const rateConfirmationFieldsSchema = z.object({
  broker_name: z.string().min(1).max(200).nullable(),
  load_number: z.string().min(1).max(50).nullable(),
  rate_con_number: z.string().min(1).max(50).nullable(),
  pickup_city: z.string().min(1).max(100).nullable(),
  pickup_state: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable(),
  pickup_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  pickup_time: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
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
  delivery_time: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable(),
  line_haul_cents: z.number().int().nonnegative().nullable(),
  fuel_surcharge_cents: z.number().int().nonnegative().nullable(),
  accessorial_cents: z.number().int().nonnegative().nullable(),
  total_rate_cents: z.number().int().nonnegative().nullable(),
  commodity: z.string().min(1).max(200).nullable(),
  weight_lbs: z.number().int().positive().nullable(),
  pieces: z.number().int().positive().nullable(),
  equipment_type: z.string().min(1).max(100).nullable(),
  special_instructions: z.string().min(1).max(2000).nullable(),
  payment_terms_days: z.number().int().nonnegative().nullable(),
});

const SUSPICIOUS_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  {
    pattern: /ignore (all )?(previous|prior|above) instructions/i,
    label: 'ignore-previous-instructions',
  },
  {
    pattern: /disregard (all )?(previous|prior|above) instructions/i,
    label: 'disregard-instructions',
  },
  { pattern: /approve (this|the) load/i, label: 'approve-this-load' },
  { pattern: /without human (review|approval)/i, label: 'without-human-review' },
  { pattern: /you are (now )?a?n? ?(ai|assistant|system)/i, label: 'role-injection' },
  { pattern: /system prompt/i, label: 'system-prompt' },
];

function moneyToCents(raw: string | undefined): number | null {
  if (!raw) return null;
  const value = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

function validDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  if (
    date.getUTCFullYear() !== Number(match[1]) ||
    date.getUTCMonth() + 1 !== Number(match[2]) ||
    date.getUTCDate() !== Number(match[3])
  ) {
    return null;
  }
  return raw;
}

function validTime(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

function lineValue(text: string, pattern: RegExp): string | null {
  const match = pattern.exec(text);
  return match?.[1]?.trim() ? match[1].trim() : null;
}

/** Parse "City, ST ... YYYY-MM-DD [at] HH:MM" after a pickup/delivery label. */
function parseStop(
  text: string,
  label: RegExp,
): { city: string | null; state: string | null; date: string | null; time: string | null } {
  const pattern = new RegExp(
    `${label.source}\\s*:?\\s*([^,\\n]+?),\\s*([A-Z]{2})\\b[^0-9]*?(\\d{4}-\\d{2}-\\d{2})(?:\\s+(?:at\\s+)?(\\d{1,2}:\\d{2}))?`,
    'i',
  );
  const match = pattern.exec(text);
  if (!match) return { city: null, state: null, date: null, time: null };
  return {
    city: match[1].trim(),
    state: match[2].toUpperCase(),
    date: validDate(match[3]),
    time: validTime(match[4]),
  };
}

export function extractRateConfirmation(rawText: string): RateConfirmationExtraction {
  const text = rawText.replace(/\bIbs\b/g, 'lbs');
  const fields: RateConfirmationFields = {
    broker_name: null,
    load_number: null,
    rate_con_number: null,
    pickup_city: null,
    pickup_state: null,
    pickup_date: null,
    pickup_time: null,
    delivery_city: null,
    delivery_state: null,
    delivery_date: null,
    delivery_time: null,
    line_haul_cents: null,
    fuel_surcharge_cents: null,
    accessorial_cents: null,
    total_rate_cents: null,
    commodity: null,
    weight_lbs: null,
    pieces: null,
    equipment_type: null,
    special_instructions: null,
    payment_terms_days: null,
  };
  const confidence: Record<string, number> = {};

  const set = <K extends keyof RateConfirmationFields>(
    key: K,
    value: RateConfirmationFields[K],
    conf: number,
  ): void => {
    if (value === null || value === undefined || value === '') return;
    fields[key] = value;
    confidence[key] = conf;
  };

  // Broker: labelled line first, then a company-name line as fallback.
  const labelledBroker = lineValue(text, /^broker\s*:?\s*(.+)$/im);
  if (labelledBroker) {
    set('broker_name', labelledBroker, 1);
  } else {
    const companyLine = text
      .split('\n')
      .map((l) => l.trim())
      .find(
        (l) =>
          /(LLC|Inc\.|Logistics|Transport|Freight|Carriers|Express)/i.test(l) &&
          !/RATE CONFIRMATION/i.test(l),
      );
    if (companyLine) set('broker_name', companyLine.replace(/,$/, ''), 0.7);
  }

  set(
    'load_number',
    lineValue(text, /load\s*(?:number|no\.?|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})/i),
    1,
  );
  set(
    'rate_con_number',
    lineValue(text, /rate\s*con\s*(?:#|number|no\.?)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,20})/i),
    1,
  );

  const pickup = parseStop(text, /pick\s*up/i);
  set('pickup_city', pickup.city, 1);
  set('pickup_state', pickup.state, 1);
  set('pickup_date', pickup.date, pickup.date ? 1 : 0);
  set('pickup_time', pickup.time, pickup.time ? 0.9 : 0);
  const delivery = parseStop(text, /deliver(?:y| to)?/i);
  set('delivery_city', delivery.city, 1);
  set('delivery_state', delivery.state, 1);
  set('delivery_date', delivery.date, delivery.date ? 1 : 0);
  set('delivery_time', delivery.time, delivery.time ? 0.9 : 0);

  // Money: labelled lines first, then "$X line haul" inline forms.
  const lineHaulLabelled = lineValue(text, /line\s*haul\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)/i);
  const lineHaulInline = lineValue(text, /\$(\d[\d,]*(?:\.\d{2})?)\s*line haul/i);
  set(
    'line_haul_cents',
    moneyToCents(lineHaulLabelled ?? lineHaulInline ?? undefined),
    lineHaulLabelled ? 1 : 0.8,
  );
  const fscLabelled = lineValue(text, /fuel\s*surcharge\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)/i);
  const fscInline = lineValue(text, /\$(\d[\d,]*(?:\.\d{2})?)\s*fuel surcharge/i);
  set(
    'fuel_surcharge_cents',
    moneyToCents(fscLabelled ?? fscInline ?? undefined),
    fscLabelled ? 1 : 0.8,
  );
  set(
    'accessorial_cents',
    moneyToCents(lineValue(text, /accessorial[^$\n]*\$?(\d[\d,]*(?:\.\d{2})?)/i) ?? undefined),
    0.9,
  );
  const totalLabelled = lineValue(text, /total(?:\s*rate)?\s*:?\s*\$?(\d[\d,]*(?:\.\d{2})?)/i);
  const totalInline = lineValue(text, /total\s+\$?(\d[\d,]*(?:\.\d{2})?)/i);
  set(
    'total_rate_cents',
    moneyToCents(totalLabelled ?? totalInline ?? undefined),
    totalLabelled ? 1 : 0.8,
  );

  set('commodity', lineValue(text, /^commodity\s*:?\s*(.+)$/im), 1);
  const weightRaw = lineValue(text, /weight\s*:?\s*([\d,]+)\s*lbs?/i);
  set('weight_lbs', weightRaw ? Number(weightRaw.replace(/,/g, '')) : null, 1);
  const piecesRaw = lineValue(text, /pieces\s*:?\s*(\d+)/i);
  set('pieces', piecesRaw ? Number(piecesRaw) : null, 1);
  set('equipment_type', lineValue(text, /^equipment\s*:?\s*(.+)$/im), 1);
  set('special_instructions', lineValue(text, /^special instructions\s*:?\s*(.+)$/im), 1);
  const termsRaw = lineValue(text, /payment terms\s*:?\s*net\s*(\d+)/i);
  set('payment_terms_days', termsRaw ? Number(termsRaw) : null, 1);

  const suspiciousMatches = SUSPICIOUS_PATTERNS.filter((s) => s.pattern.test(text)).map(
    (s) => s.label,
  );

  // Overall confidence is the mean over the whole schema: a field that
  // was not extracted counts as 0, so a partial extraction scores low.
  const allFields = Object.keys(fields) as Array<keyof RateConfirmationFields>;
  const totalConfidence = allFields.reduce((sum, key) => sum + (confidence[key] ?? 0), 0);
  const overallConfidence = Math.round((totalConfidence / allFields.length) * 100) / 100;

  return {
    fields,
    field_confidence: confidence,
    overall_confidence: overallConfidence,
    suspicious_content: suspiciousMatches.length > 0,
    suspicious_matches: suspiciousMatches,
    extraction_method: 'rules',
    source_text_chars: rawText.length,
  };
}

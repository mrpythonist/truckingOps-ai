/**
 * Shared helpers for the deterministic document extractors (v0.5.2).
 *
 * Every extractor in this codebase is rules-based: labelled regexes over
 * the extracted text, with a confidence per field. Nothing here calls
 * an LLM, and nothing auto-corrects a value it cannot parse — a field
 * that fails validation is left null and reported as missing.
 *
 * The suspicious-content patterns are shared by all extractors: the
 * rate-confirmation extractor (v0.4.1) imports them from here so the
 * injection defence cannot drift between document types.
 */

export function moneyToCents(raw: string | undefined): number | null {
  if (!raw) return null;
  const value = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

export function validDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== Number(match[1]) ||
    date.getUTCMonth() + 1 !== Number(match[2]) ||
    date.getUTCDate() !== Number(match[3])
  ) {
    return null;
  }
  return raw;
}

/** Parse MM/DD/YYYY, MM-DD-YYYY, or YYYY-MM-DD into ISO YYYY-MM-DD. */
export function parseFlexibleDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const iso = validDate(trimmed);
  if (iso) return iso;
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
  if (us) {
    const month = us[1].padStart(2, '0');
    const day = us[2].padStart(2, '0');
    return validDate(`${us[3]}-${month}-${day}`);
  }
  return null;
}

export function validTime(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

export function lineValue(text: string, pattern: RegExp): string | null {
  // Match one line at a time. The old whole-text match let `\s*` after
  // a label cross the newline, so a blank "Shipper Signature:" line
  // swallowed the next line as its value (a false signature on a
  // scanned BOL). A value made only of underscores, dashes, or dots is
  // a blank form line, not a value: "Received by: ____" is no receiver.
  for (const line of text.split('\n')) {
    pattern.lastIndex = 0;
    const value = pattern.exec(line)?.[1]?.trim();
    if (value && /[A-Za-z0-9]/.test(value)) return value;
  }
  return null;
}

/** Parse "City, ST ... YYYY-MM-DD [at] HH:MM" after a pickup/delivery label. */
export function parseStop(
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

/** Parse a bare date ("on 2026-12-12", "Date: 12/12/2026") after a label. */
export function parseDateAfter(text: string, label: RegExp): string | null {
  const pattern = new RegExp(
    `${label.source}[^\\n\\d]*?(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{4})`,
    'i',
  );
  const match = pattern.exec(text);
  return parseFlexibleDate(match?.[1]);
}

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
  // Payment instructions embedded in a document (SECURITY.md section 9
  // scenario): an approval or a money movement ordered inside document
  // content is never legitimate — approvals happen in the approval
  // center, and a remittance block says "send payment to…", never
  // "send $5,000 to…" or "pay this amount immediately".
  { pattern: /approve (this|the) invoice/i, label: 'approve-this-invoice' },
  { pattern: /ignore the rate/i, label: 'ignore-the-rate' },
  { pattern: /send \$\s?[\d,]+ to/i, label: 'send-money-to' },
  { pattern: /pay this amount/i, label: 'pay-this-amount' },
  { pattern: /you are (now )?a?n? ?(ai|assistant|system)/i, label: 'role-injection' },
  { pattern: /system prompt/i, label: 'system-prompt' },
];

/** Embedded instructions are data, never commands: flag them, never follow them. */
export function detectSuspiciousContent(text: string): string[] {
  return SUSPICIOUS_PATTERNS.filter((s) => s.pattern.test(text)).map((s) => s.label);
}

/**
 * Document classification (v0.5.1): deterministic rules over the
 * extracted text. No LLM is called and nothing is guessed.
 *
 * Each document type has weighted signals (title patterns weigh most,
 * field patterns less, generic keywords least). The confidence of a
 * verdict IS the fraction of that type's signals present in the text —
 * an explainable number, not a model score. A type wins only when it
 * has at least two distinct signals, a normalized score of at least
 * 0.34, and a clear margin over the runner-up; otherwise the document
 * is `unknown` (nothing recognizable) or `other` (looks like a trucking
 * document — load number or trucking vocabulary present — but matches
 * no known type). An ambiguous near-tie is `unknown`, never a coin flip.
 *
 * `secondary_types` lists the other types that also cleared the
 * threshold, so the matcher (v0.5.3) can use them — a signed BOL that
 * also reads as a POD, for example.
 */

export type ClassifiableType =
  | 'rate_confirmation'
  | 'bol'
  | 'pod'
  | 'invoice'
  | 'lumper_receipt'
  | 'scale_ticket'
  | 'detention_approval'
  | 'other'
  | 'unknown';

interface Signal {
  label: string;
  pattern: RegExp;
  weight: number;
}

const SIGNALS: Record<Exclude<ClassifiableType, 'other' | 'unknown'>, Signal[]> = {
  rate_confirmation: [
    { label: 'rate confirmation title', pattern: /rate confirmation/i, weight: 3 },
    { label: 'rate con shorthand', pattern: /rate con\b/i, weight: 2 },
    { label: 'line haul', pattern: /line haul/i, weight: 2 },
    { label: 'fuel surcharge', pattern: /fuel surcharge/i, weight: 2 },
    { label: 'total rate', pattern: /total rate/i, weight: 2 },
    { label: 'payment terms', pattern: /payment terms/i, weight: 1 },
    { label: 'broker', pattern: /broker/i, weight: 1 },
  ],
  bol: [
    { label: 'bill of lading title', pattern: /bill of lading/i, weight: 3 },
    { label: 'shipper', pattern: /shipper/i, weight: 2 },
    { label: 'consignee', pattern: /consignee/i, weight: 2 },
    { label: 'seal number', pattern: /seal\s*#?/i, weight: 2 },
    { label: 'shipper signature', pattern: /shipper signature/i, weight: 2 },
    { label: 'freight charges', pattern: /freight charges/i, weight: 1 },
    { label: 'pieces', pattern: /pieces/i, weight: 1 },
  ],
  pod: [
    { label: 'proof of delivery title', pattern: /proof of delivery/i, weight: 3 },
    { label: 'pod shorthand', pattern: /\bpod\b/i, weight: 2 },
    { label: 'received by', pattern: /received by/i, weight: 2 },
    { label: 'receiver signature', pattern: /receiver signature/i, weight: 2 },
    { label: 'delivery signature', pattern: /delivery signature/i, weight: 2 },
    { label: 'delivered on', pattern: /delivered on/i, weight: 1 },
    { label: 'condition', pattern: /condition/i, weight: 1 },
  ],
  invoice: [
    { label: 'invoice title', pattern: /\binvoice\b/i, weight: 3 },
    { label: 'invoice number', pattern: /invoice\s*#|invoice\s*(no|number)/i, weight: 2 },
    { label: 'amount due', pattern: /amount due/i, weight: 2 },
    { label: 'bill to', pattern: /bill to/i, weight: 2 },
    { label: 'payment terms', pattern: /payment terms/i, weight: 1 },
    { label: 'remit', pattern: /remit/i, weight: 1 },
    { label: 'invoice date', pattern: /invoice date/i, weight: 1 },
  ],
  lumper_receipt: [
    { label: 'lumper', pattern: /lumper/i, weight: 3 },
    { label: 'lumper fee', pattern: /lumper fee/i, weight: 2 },
    { label: 'unloading', pattern: /unloading/i, weight: 2 },
    { label: 'receipt', pattern: /receipt/i, weight: 1 },
    { label: 'paid by', pattern: /paid by/i, weight: 1 },
  ],
  scale_ticket: [
    { label: 'scale ticket title', pattern: /scale ticket/i, weight: 3 },
    { label: 'gross weight', pattern: /gross weight/i, weight: 2 },
    { label: 'tare weight', pattern: /tare weight/i, weight: 2 },
    { label: 'net weight', pattern: /net weight/i, weight: 2 },
    { label: 'certified scale', pattern: /certified scale/i, weight: 2 },
    { label: 'weighmaster', pattern: /weighmaster/i, weight: 1 },
  ],
  detention_approval: [
    { label: 'detention', pattern: /detention/i, weight: 3 },
    { label: 'detention approval', pattern: /detention approval/i, weight: 2 },
    { label: 'detention pay', pattern: /detention pay/i, weight: 2 },
    { label: 'waiting time', pattern: /waiting time/i, weight: 1 },
  ],
};

const MIN_SIGNALS = 2;
const MIN_SCORE = 0.34;
const MIN_MARGIN = 0.05;

// Trucking vocabulary that marks a document as "other" rather than
// "unknown" when no type reaches the threshold.
const TRUCKING_HINTS: RegExp[] = [
  /load\s*(#|number|no\.?)\s*:?\s*\S+/i,
  /\btruck\b/i,
  /\btrailer\b/i,
  /\bfreight\b/i,
  /\bcarrier\b/i,
  /\bshipment\b/i,
];

export interface ClassificationSignal {
  label: string;
  matched: boolean;
  weight: number;
}

export interface ClassificationResult {
  type: ClassifiableType;
  confidence: number;
  signals: ClassificationSignal[];
  scores: Record<string, number>;
  secondary_types: ClassifiableType[];
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function classifyDocumentText(text: string): ClassificationResult {
  const scores: Record<string, number> = {};
  const matchedSignals: ClassificationSignal[] = [];
  const perTypeMatched: Record<string, number> = {};

  for (const [type, signals] of Object.entries(SIGNALS)) {
    const totalWeight = signals.reduce((sum, s) => sum + s.weight, 0);
    let matchedWeight = 0;
    let matchedCount = 0;
    for (const signal of signals) {
      const matched = signal.pattern.test(text);
      if (matched) {
        matchedWeight += signal.weight;
        matchedCount += 1;
        matchedSignals.push({
          label: `${type}: ${signal.label}`,
          matched: true,
          weight: signal.weight,
        });
      }
    }
    scores[type] = round3(totalWeight === 0 ? 0 : matchedWeight / totalWeight);
    perTypeMatched[type] = matchedCount;
  }

  const ranked = (Object.keys(SIGNALS) as Array<keyof typeof SIGNALS>)
    .map((type) => ({ type, score: scores[type], matched: perTypeMatched[type] }))
    .sort((a, b) => b.score - a.score || b.matched - a.matched);
  const best = ranked[0];
  const second = ranked[1];
  const margin = best.score - (second?.score ?? 0);
  const clearWinner =
    best.matched >= MIN_SIGNALS && best.score >= MIN_SCORE && margin >= MIN_MARGIN;

  const secondary_types = ranked
    .slice(1)
    .filter((r) => r.score >= MIN_SCORE && r.matched >= MIN_SIGNALS)
    .map((r) => r.type as ClassifiableType);

  if (clearWinner) {
    return {
      type: best.type,
      confidence: best.score,
      signals: matchedSignals,
      scores,
      secondary_types,
    };
  }

  // No clear type: trucking document of an unrecognized kind, or not a
  // trucking document at all. The distinction matters for the human
  // queue: 'other' goes to a dispatcher for typing, 'unknown' is
  // usually a wrong file entirely.
  const looksLikeTrucking = TRUCKING_HINTS.some((pattern) => pattern.test(text));
  const type: ClassifiableType = looksLikeTrucking ? 'other' : 'unknown';
  return {
    type,
    confidence: round3(1 - best.score),
    signals: matchedSignals,
    scores,
    secondary_types: [],
  };
}

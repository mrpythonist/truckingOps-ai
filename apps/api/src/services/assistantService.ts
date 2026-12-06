/**
 * Natural Language Operations Assistant (v0.8.3).
 *
 * DETERMINISTIC, NOT A FREE-FORM LLM. There is no model call here, no
 * API key, $0 cost. A question is normalized and matched against an
 * allowlisted intent catalog of regex patterns; the answer is built
 * from the tenant's own database rows with parameterized queries.
 *
 * Safety rules (these are the whole point of the module):
 * - No raw SQL is ever built from the question. The question only
 *   selects an intent and, for load/invoice status, an identifier
 *   that is passed as a bound parameter to an exact-match lookup.
 * - Injection-looking input (SQL keywords, comment markers, UNION
 *   SELECT) is refused as `unsupported` before any parsing — it can
 *   never reach a query, because there is no query for it to reach.
 * - Every question is tenant-scoped, and every intent has a data
 *   permission gate: a caller without the underlying permission gets
 *   `rejected` with the required permission named, never data.
 * - Every answer cites its source rows ({source_table, row_id}).
 *   Aggregate answers cite the contributing row ids (capped at 100,
 *   with `citations_truncated` set when capped).
 * - Every question is logged to `assistant_queries`, answered or not.
 */
import { query, queryOne } from '../db';
import { classifyExpiry } from './complianceService';
import { computeAging, listOverdue } from './paymentFollowupService';
import {
  computeDelayedLoads,
  computeExceptionsSummary,
  computeMissingPod,
  computeRevenue,
  computeUtilization,
} from './intelligenceService';

export type AssistantIntent =
  | 'overdue_invoices'
  | 'outstanding_balance'
  | 'delayed_loads'
  | 'missing_pod'
  | 'load_status'
  | 'revenue_summary'
  | 'truck_utilization'
  | 'driver_documents'
  | 'exceptions_summary'
  | 'invoice_status';

export type AssistantStatus = 'answered' | 'unsupported' | 'rejected';

export interface Citation {
  source_table: string;
  row_id: string;
}

export interface AssistantAnswer {
  text: string;
  [key: string]: unknown;
}

export interface AssistantResult {
  question: string;
  intent: AssistantIntent | null;
  status: AssistantStatus;
  reason?: string;
  answer: AssistantAnswer | null;
  citations: Citation[];
  citations_truncated?: boolean;
}

export interface IntentInfo {
  intent: AssistantIntent;
  description: string;
  example: string;
  required_permission: string;
}

export const INTENT_CATALOG: IntentInfo[] = [
  {
    intent: 'overdue_invoices',
    description: 'List invoices past their due date with a balance due.',
    example: 'Which invoices are overdue?',
    required_permission: 'invoices:view',
  },
  {
    intent: 'outstanding_balance',
    description: 'Total outstanding balance across open invoices, by aging bucket.',
    example: 'How much is outstanding?',
    required_permission: 'invoices:view',
  },
  {
    intent: 'delayed_loads',
    description: 'Loads past their delivery date that are not yet delivered.',
    example: 'Which loads are delayed?',
    required_permission: 'loads:view',
  },
  {
    intent: 'missing_pod',
    description: 'Delivered loads with no proof-of-delivery document.',
    example: 'Which loads are missing a POD?',
    required_permission: 'loads:view',
  },
  {
    intent: 'load_status',
    description: 'Status, dates, and assignment of one load by load number.',
    example: 'What is the status of load LD-1A2B3C4D?',
    required_permission: 'loads:view',
  },
  {
    intent: 'revenue_summary',
    description: 'Revenue for today: delivered loads, issued invoices, received payments.',
    example: 'How much revenue did we make today?',
    required_permission: 'intelligence:view',
  },
  {
    intent: 'truck_utilization',
    description: 'How busy the trucks are today, as a percentage of the fleet.',
    example: 'How busy are our trucks?',
    required_permission: 'intelligence:view',
  },
  {
    intent: 'driver_documents',
    description: 'Drivers with expired, expiring-soon, or missing CDL / medical documents.',
    example: 'Which drivers have expiring CDLs?',
    required_permission: 'compliance:view',
  },
  {
    intent: 'exceptions_summary',
    description: 'Open operational exceptions, by type and severity.',
    example: 'What exceptions are open?',
    required_permission: 'exceptions:view',
  },
  {
    intent: 'invoice_status',
    description: 'Status, total, balance, and due date of one invoice by invoice number.',
    example: 'What is the status of invoice INV-1A2B3C4D?',
    required_permission: 'invoices:view',
  },
];

const REQUIRED_PERMISSION: Record<AssistantIntent, string> = Object.fromEntries(
  INTENT_CATALOG.map((info) => [info.intent, info.required_permission]),
) as Record<AssistantIntent, string>;

/** Patterns that look like an injection attempt, not a question. */
const INJECTION_PATTERNS = [
  /--/,
  /\/\*/,
  /\bunion\s+(all\s+)?select\b/,
  /\bdrop\s+table\b/,
  /\bdelete\s+from\b/,
  /\binsert\s+into\b/,
  /\bor\s+1\s*=\s*1\b/,
  /;\s*(drop|delete|update|insert|select)\b/,
];

/**
 * Intent patterns, most specific first. Each entry matches the
 * normalized question; `captures` pulls the identifier out of the
 * match groups for load/invoice status.
 */
const INTENT_PATTERNS: Array<{
  intent: AssistantIntent;
  patterns: RegExp[];
  capture?: (match: RegExpMatchArray) => Record<string, string>;
}> = [
  {
    intent: 'load_status',
    patterns: [
      /(?:status of|where is|track)\s+(?:the\s+)?load\s+([a-z0-9][a-z0-9-]*)/,
      /load\s+([a-z0-9][a-z0-9-]*)\s+(?:status|where|location)/,
    ],
    capture: (m) => ({ load_number: m[1] }),
  },
  {
    intent: 'invoice_status',
    patterns: [
      /(?:status of|where is)\s+(?:the\s+)?invoice\s+([a-z0-9][a-z0-9-]*)/,
      /invoice\s+([a-z0-9][a-z0-9-]*)\s+status/,
    ],
    capture: (m) => ({ invoice_number: m[1] }),
  },
  {
    intent: 'overdue_invoices',
    patterns: [/\boverdue\b.*\binvoices?\b/, /\binvoices?\b.*\boverdue\b/],
  },
  {
    intent: 'outstanding_balance',
    patterns: [
      /\boutstanding\b/,
      /how much .*?\b(owe|owed|due)\b/,
      /\btotal\b.*\b(balance|outstanding)\b/,
      /\bbalance\b.*\b(due|outstanding)\b/,
    ],
  },
  {
    intent: 'delayed_loads',
    patterns: [/\b(delayed|late)\b.*\bloads?\b/, /\bloads?\b.*\b(delayed|late)\b/],
  },
  {
    intent: 'missing_pod',
    patterns: [
      /\bmissing\b.*\bpod\b/,
      /\bpod\b.*\bmissing\b/,
      /\bloads?\b.*\bwithout\b.*\bpod\b/,
      /\bno\b.*\bpod\b/,
    ],
  },
  {
    intent: 'revenue_summary',
    patterns: [/\brevenue\b/, /how much (did we )?(make|earn)/, /\bearnings\b/],
  },
  {
    intent: 'truck_utilization',
    patterns: [/\butilization\b/, /how busy.*\btrucks?\b/, /\btrucks?\b.*\bbusy\b/],
  },
  {
    intent: 'driver_documents',
    patterns: [
      /\bcdls?\b.*\b(expiring|expired|missing)\b/,
      /\b(expiring|expired)\b.*\bcdls?\b/,
      /\bmedical\b.*\b(expiring|expired|certificate)\b/,
      /\bdriver'?s?\b.*\bdocuments?\b/,
      /\bdocuments?\b.*\b(driver|cdls?|medical)\b/,
    ],
  },
  {
    intent: 'exceptions_summary',
    patterns: [/\bexceptions?\b/, /\bopen\b.*\b(problems|issues)\b/],
  },
];

export function normalizeQuestion(question: string): string {
  return question
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function looksLikeInjection(normalized: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function parseQuestion(
  question: string,
): { intent: AssistantIntent; captures: Record<string, string> } | null {
  const normalized = normalizeQuestion(question);
  if (!normalized || looksLikeInjection(normalized)) return null;
  for (const entry of INTENT_PATTERNS) {
    for (const pattern of entry.patterns) {
      const match = normalized.match(pattern);
      if (match) {
        return {
          intent: entry.intent,
          captures: entry.capture ? entry.capture(match) : {},
        };
      }
    }
  }
  return null;
}

const CITATION_CAP = 100;

function citationsFor(rows: Array<{ id: string }>, table: string): Citation[] {
  return rows.slice(0, CITATION_CAP).map((row) => ({ source_table: table, row_id: row.id }));
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function dollars(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
}

async function answerIntent(
  organizationId: string,
  intent: AssistantIntent,
  captures: Record<string, string>,
): Promise<{ answer: AssistantAnswer; citations: Citation[]; truncated: boolean }> {
  const today = todayUtc();
  switch (intent) {
    case 'overdue_invoices': {
      const rows = await listOverdue(organizationId, today);
      const total = rows.reduce((sum, row) => sum + row.balance_cents, 0);
      return {
        answer: {
          text: `${rows.length} overdue invoice(s) totalling ${dollars(total)}.`,
          count: rows.length,
          total_balance_cents: total,
          invoices: rows.map((row) => ({
            invoice_number: row.invoice_number,
            load_number: row.load_number,
            balance_cents: row.balance_cents,
            due_date: row.due_date,
            days_overdue: row.days_overdue,
          })),
        },
        citations: citationsFor(
          rows.map((row) => ({ id: row.invoice_id })),
          'invoices',
        ),
        truncated: rows.length > CITATION_CAP,
      };
    }
    case 'outstanding_balance': {
      const aging = await computeAging(organizationId, today);
      return {
        answer: {
          text: `${aging.totals.invoices} open invoice(s) with ${dollars(aging.totals.balance_cents)} outstanding.`,
          invoices: aging.totals.invoices,
          balance_cents: aging.totals.balance_cents,
          buckets: aging.buckets,
        },
        citations: citationsFor(
          aging.invoices.map((row) => ({ id: row.invoice_id })),
          'invoices',
        ),
        truncated: aging.invoices.length > CITATION_CAP,
      };
    }
    case 'delayed_loads': {
      const rows = await computeDelayedLoads(organizationId, today);
      return {
        answer: {
          text: `${rows.length} delayed load(s).`,
          count: rows.length,
          loads: rows.map((row) => ({
            load_number: row.load_number,
            status: row.status,
            delivery_date: row.delivery_date,
            days_late: row.days_late,
          })),
        },
        citations: citationsFor(
          rows.map((row) => ({ id: row.load_id })),
          'loads',
        ),
        truncated: rows.length > CITATION_CAP,
      };
    }
    case 'missing_pod': {
      const rows = await computeMissingPod(organizationId, today);
      return {
        answer: {
          text: `${rows.length} delivered load(s) with no POD.`,
          count: rows.length,
          loads: rows.map((row) => ({
            load_number: row.load_number,
            status: row.status,
            delivery_date: row.delivery_date,
          })),
        },
        citations: citationsFor(
          rows.map((row) => ({ id: row.load_id })),
          'loads',
        ),
        truncated: rows.length > CITATION_CAP,
      };
    }
    case 'load_status': {
      const row = await queryOne<{
        id: string;
        load_number: string | null;
        status: string;
        pickup_date: string | null;
        delivery_date: string | null;
        driver_id: string | null;
        truck_id: string | null;
      }>(
        `SELECT id, load_number, status, pickup_date::text, delivery_date::text, driver_id, truck_id
         FROM loads WHERE organization_id = $1 AND lower(load_number) = lower($2)`,
        [organizationId, captures.load_number],
      );
      if (!row) {
        return {
          answer: {
            text: `No load with number ${captures.load_number} in your organization.`,
            found: false,
          },
          citations: [],
          truncated: false,
        };
      }
      return {
        answer: {
          text: `Load ${row.load_number} is ${row.status}.`,
          found: true,
          load_number: row.load_number,
          status: row.status,
          pickup_date: row.pickup_date,
          delivery_date: row.delivery_date,
        },
        citations: [{ source_table: 'loads', row_id: row.id }],
        truncated: false,
      };
    }
    case 'revenue_summary': {
      const revenue = await computeRevenue(organizationId, today, today);
      const loadRows = await query<{ id: string }>(
        `SELECT id FROM loads WHERE organization_id = $1
         AND status IN ('delivered', 'invoiced', 'paid')
         AND delivery_date >= $2::date AND delivery_date < ($2::date + INTERVAL '1 day')`,
        [organizationId, today],
      );
      const invoiceRows = await query<{ id: string }>(
        `SELECT id FROM invoices WHERE organization_id = $1 AND status <> 'void'
         AND issue_date >= $2::date AND issue_date <= $2::date`,
        [organizationId, today],
      );
      const paymentRows = await query<{ id: string }>(
        `SELECT id FROM payments WHERE organization_id = $1 AND status = 'received'
         AND payment_date >= $2::date AND payment_date <= $2::date`,
        [organizationId, today],
      );
      const citations = [
        ...citationsFor(loadRows, 'loads'),
        ...citationsFor(invoiceRows, 'invoices'),
        ...citationsFor(paymentRows, 'payments'),
      ];
      return {
        answer: {
          text:
            `Today: ${revenue.delivered_loads.count} delivered load(s) at ` +
            `${dollars(revenue.delivered_loads.total_rate_cents)}, ` +
            `${revenue.invoices_issued.count} invoice(s) issued at ` +
            `${dollars(revenue.invoices_issued.total_cents)}, ` +
            `${revenue.payments_received.count} payment(s) received at ` +
            `${dollars(revenue.payments_received.amount_cents)}.`,
          period: today,
          ...revenue,
        },
        citations,
        truncated: loadRows.length + invoiceRows.length + paymentRows.length > CITATION_CAP,
      };
    }
    case 'truck_utilization': {
      const util = await computeUtilization(organizationId, today, today);
      const busyRows = await query<{ id: string }>(
        `SELECT DISTINCT truck_id AS id FROM loads
         WHERE organization_id = $1 AND truck_id IS NOT NULL
           AND status <> 'cancelled'
           AND pickup_date IS NOT NULL
           AND pickup_date < ($2::date + INTERVAL '1 day')
           AND (delivery_date IS NULL OR delivery_date >= $2::date)`,
        [organizationId, today],
      );
      return {
        answer: {
          text: `${util.busy_trucks} of ${util.total_trucks} trucks busy today (${util.utilization_percent}%).`,
          ...util,
        },
        citations: citationsFor(busyRows, 'trucks'),
        truncated: busyRows.length > CITATION_CAP,
      };
    }
    case 'driver_documents': {
      const drivers = await query<{
        id: string;
        first_name: string;
        last_name: string;
        cdl_number: string | null;
        cdl_expiry: string | null;
        medical_cert_expiry: string | null;
      }>(
        `SELECT id, first_name, last_name, cdl_number,
                cdl_expiry::text AS cdl_expiry, medical_cert_expiry::text AS medical_cert_expiry
         FROM drivers WHERE organization_id = $1 AND deleted_at IS NULL`,
        [organizationId],
      );
      const flagged = drivers
        .map((driver) => {
          const cdl = driver.cdl_number
            ? classifyExpiry(driver.cdl_expiry, today).state
            : 'missing';
          const medical = classifyExpiry(driver.medical_cert_expiry, today).state;
          return {
            driver_id: driver.id,
            name: `${driver.first_name} ${driver.last_name}`,
            cdl: cdl,
            medical_certificate: medical,
          };
        })
        .filter((item) => item.cdl !== 'valid' || item.medical_certificate !== 'valid');
      return {
        answer: {
          text: `${flagged.length} driver(s) with an expired, expiring-soon, or missing document.`,
          count: flagged.length,
          drivers: flagged,
        },
        citations: citationsFor(
          flagged.map((item) => ({ id: item.driver_id })),
          'drivers',
        ),
        truncated: flagged.length > CITATION_CAP,
      };
    }
    case 'exceptions_summary': {
      const summary = await computeExceptionsSummary(organizationId);
      return {
        answer: {
          text: `${summary.open_total} open exception(s).`,
          ...summary,
        },
        citations: citationsFor(
          summary.rows.map((row) => ({ id: row.id })),
          'exceptions',
        ),
        truncated: summary.rows.length > CITATION_CAP,
      };
    }
    case 'invoice_status': {
      const row = await queryOne<{
        id: string;
        invoice_number: string;
        status: string;
        total_cents: number;
        due_date: string | null;
      }>(
        `SELECT id, invoice_number, status, total_cents, due_date::text AS due_date
         FROM invoices WHERE organization_id = $1 AND lower(invoice_number) = lower($2)`,
        [organizationId, captures.invoice_number],
      );
      if (!row) {
        return {
          answer: {
            text: `No invoice with number ${captures.invoice_number} in your organization.`,
            found: false,
          },
          citations: [],
          truncated: false,
        };
      }
      const paid = await queryOne<{ total: string }>(
        `SELECT COALESCE(SUM(amount_cents), 0)::text AS total FROM payments
         WHERE invoice_id = $1 AND status = 'received'`,
        [row.id],
      );
      const balance = row.total_cents - Number(paid?.total ?? 0);
      return {
        answer: {
          text: `Invoice ${row.invoice_number} is ${row.status} with ${dollars(balance)} outstanding.`,
          found: true,
          invoice_number: row.invoice_number,
          status: row.status,
          total_cents: row.total_cents,
          balance_cents: balance,
          due_date: row.due_date,
        },
        citations: [{ source_table: 'invoices', row_id: row.id }],
        truncated: false,
      };
    }
  }
}

async function logQuery(
  organizationId: string,
  userId: string,
  question: string,
  intent: AssistantIntent | null,
  status: AssistantStatus,
  answer: AssistantAnswer | null,
  citations: Citation[],
): Promise<void> {
  await query(
    `INSERT INTO assistant_queries
       (organization_id, asked_by, question, intent, status, answer, citations)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
    [
      organizationId,
      userId,
      question,
      intent,
      status,
      answer ? JSON.stringify(answer) : null,
      JSON.stringify(citations),
    ],
  );
}

/**
 * Ask a question. Parses, gates on the intent's data permission,
 * answers from the database, and logs the question — in that order.
 * Nothing here calls a model.
 */
export async function askAssistant(
  organizationId: string,
  userId: string,
  permissions: string[],
  question: string,
): Promise<AssistantResult> {
  const trimmed = question.trim();
  if (!trimmed) {
    const result: AssistantResult = {
      question,
      intent: null,
      status: 'unsupported',
      reason: 'Empty question.',
      answer: null,
      citations: [],
    };
    await logQuery(organizationId, userId, question, null, 'unsupported', null, []);
    return result;
  }
  const parsed = parseQuestion(trimmed);
  if (!parsed) {
    const result: AssistantResult = {
      question,
      intent: null,
      status: 'unsupported',
      reason:
        'That question is not one I can answer. See GET /v1/assistant/supported for the questions I support.',
      answer: null,
      citations: [],
    };
    await logQuery(organizationId, userId, question, null, 'unsupported', null, []);
    return result;
  }
  const required = REQUIRED_PERMISSION[parsed.intent];
  if (!permissions.includes(required)) {
    const result: AssistantResult = {
      question,
      intent: parsed.intent,
      status: 'rejected',
      reason: `This question needs the ${required} permission, which your role does not have.`,
      answer: null,
      citations: [],
    };
    await logQuery(organizationId, userId, question, parsed.intent, 'rejected', null, []);
    return result;
  }
  const { answer, citations, truncated } = await answerIntent(
    organizationId,
    parsed.intent,
    parsed.captures,
  );
  const result: AssistantResult = {
    question,
    intent: parsed.intent,
    status: 'answered',
    answer,
    citations,
    ...(truncated ? { citations_truncated: true } : {}),
  };
  await logQuery(organizationId, userId, question, parsed.intent, 'answered', answer, citations);
  return result;
}

export async function listQueries(
  organizationId: string,
  limit = 50,
): Promise<
  Array<{
    id: string;
    question: string;
    intent: AssistantIntent | null;
    status: AssistantStatus;
    answer: AssistantAnswer | null;
    citations: Citation[];
    created_at: string;
  }>
> {
  return query(
    `SELECT id, question, intent, status, answer, citations, created_at
     FROM assistant_queries WHERE organization_id = $1
     ORDER BY created_at DESC LIMIT $2`,
    [organizationId, limit],
  );
}

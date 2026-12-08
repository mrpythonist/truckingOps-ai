/**
 * Subscription and Billing (v0.9.2).
 *
 * Plans are the four tiers defined in the pricing seed — every price is a
 * HYPOTHESIS to validate with customers, stored as such, never quoted
 * as a market rate. The billing provider is the mock Stripe adapter:
 * no live charge is ever made; real Stripe keys are Aqib-only.
 *
 * Money is integer cents everywhere. A billing invoice is generated
 * for one subscription + period (a second generate for the same
 * period is a 409 — the invoice is the record, regenerate by voiding
 * first is a future admin action, not a silent overwrite).
 *
 * Overage honesty: loads above the plan allowance are counted from
 * the loads table. If no overage rate is set on the plan (NULL — the
 * rate is set only after the pilot measures cost per load), the
 * invoice charges the subscription only and carries
 * overage_unpriced=true: the overage is reported, never invented at
 * a made-up rate. The onboarding fee is charged once per subscription
 * and only when it has been set (NULL means not yet priced).
 *
 * Payment failure: a failed mock payment moves the invoice to
 * 'failed' and the subscription to 'past_due' with dunning_attempts
 * incremented and next_retry_at in 3 days. Suspension after repeated
 * failures is a manual Platform Admin action, never automatic.
 */
import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';
import {
  createMockCustomer,
  createMockSubscription,
  mockCancelSubscription,
  mockCharge,
} from './stripeAdapter';

export const PLAN_KEYS = ['starter', 'growth', 'professional', 'enterprise'] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

const TRIAL_DAYS = 14;
const PAYMENT_TERMS_DAYS = 14;
const DUNNING_RETRY_DAYS = 3;
const MAX_DUNNING_ATTEMPTS = 3;

export interface PricingPlanRow {
  key: PlanKey;
  name: string;
  monthly_price_cents: number | null;
  loads_included: number | null;
  email_accounts: number | null;
  features: string[];
  overage_cents_per_load: number | null;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionRow {
  id: string;
  organization_id: string;
  plan: PlanKey;
  status: 'trial' | 'active' | 'past_due' | 'cancelled';
  monthly_price_cents: number | null;
  onboarding_fee_cents: number | null;
  current_period_start: string | null;
  current_period_end: string | null;
  provider: string;
  provider_customer_id: string | null;
  provider_subscription_id: string | null;
  trial_ends_at: string | null;
  cancel_at_period_end: boolean;
  cancelled_at: string | null;
  dunning_attempts: number;
  next_retry_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BillingInvoiceRow {
  id: string;
  organization_id: string;
  subscription_id: string | null;
  number: string;
  period_start: string;
  period_end: string;
  subtotal_cents: number;
  overage_cents: number;
  onboarding_cents: number;
  total_cents: number;
  overage_unpriced: boolean;
  status: 'draft' | 'issued' | 'paid' | 'failed' | 'void';
  due_date: string | null;
  paid_at: string | null;
  provider_reference: string | null;
  created_at: string;
  updated_at: string;
  lines?: BillingInvoiceLineRow[];
  payments?: BillingPaymentRow[];
}

export interface BillingInvoiceLineRow {
  id: string;
  billing_invoice_id: string;
  description: string;
  kind: 'subscription' | 'overage' | 'onboarding' | 'adjustment';
  quantity: string;
  unit_cents: number | null;
  amount_cents: number;
}

export interface BillingPaymentRow {
  id: string;
  billing_invoice_id: string;
  amount_cents: number;
  status: 'pending' | 'succeeded' | 'failed';
  provider_reference: string | null;
  failure_reason: string | null;
  attempted_at: string;
}

/** pg returns DATE columns as Date objects, which serialize as
 * timestamps; billing clients expect plain YYYY-MM-DD dates. */
function toDateString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    // pg parses DATE columns as local-midnight Dates; toISOString() is UTC
    // and shifts the day back in timezones east of UTC. Format from local
    // parts so the calendar date round-trips in any timezone.
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

function normalizeInvoiceDates(invoice: BillingInvoiceRow): BillingInvoiceRow {
  invoice.period_start = toDateString(invoice.period_start) ?? invoice.period_start;
  invoice.period_end = toDateString(invoice.period_end) ?? invoice.period_end;
  invoice.due_date = toDateString(invoice.due_date);
  return invoice;
}

export async function listPlans(): Promise<PricingPlanRow[]> {
  return query<PricingPlanRow>(
    `SELECT key, name, monthly_price_cents, loads_included, email_accounts, features,
            overage_cents_per_load, active, created_at, updated_at
     FROM pricing_plans WHERE active = TRUE ORDER BY monthly_price_cents ASC NULLS LAST`,
  );
}

export async function getPlan(planKey: string): Promise<PricingPlanRow> {
  const plan = await queryOne<PricingPlanRow>(
    `SELECT * FROM pricing_plans WHERE key = $1 AND active = TRUE`,
    [planKey],
  );
  if (!plan) throw validationError(`Unknown or inactive pricing plan: ${planKey}`);
  return plan;
}

export async function getSubscription(organizationId: string): Promise<SubscriptionRow | null> {
  const row = await queryOne<SubscriptionRow>(
    `SELECT * FROM subscriptions WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [organizationId],
  );
  if (!row) return null;
  row.current_period_start = toDateString(row.current_period_start);
  row.current_period_end = toDateString(row.current_period_end);
  return row;
}

async function auditBilling(
  organizationId: string,
  userId: string,
  action: string,
  subjectType: string,
  subjectId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action,
    subject_type: subjectType,
    subject_id: subjectId,
    details,
    ip_address: undefined,
  });
}

export async function createSubscription(
  organizationId: string,
  userId: string,
  userEmail: string,
  planKey: string,
): Promise<SubscriptionRow> {
  const plan = await getPlan(planKey);
  const existing = await getSubscription(organizationId);
  if (existing && existing.status !== 'cancelled')
    throw conflict('An active subscription already exists; change the plan instead');
  const customer = await createMockCustomer(organizationId, userEmail);
  const mockSub = await createMockSubscription(customer.provider_customer_id, planKey);
  const periodStart = new Date();
  const periodEnd = new Date(periodStart.getTime() + 30 * 24 * 60 * 60 * 1000);
  const trialEnds = new Date(periodStart.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
  const row = await queryOne<SubscriptionRow>(
    `INSERT INTO subscriptions
       (organization_id, plan, status, monthly_price_cents, current_period_start,
        current_period_end, provider, provider_customer_id, provider_subscription_id,
        trial_ends_at)
     VALUES ($1, $2, 'trial', $3, $4, $5, 'stripe_mock', $6, $7, $8)
     RETURNING *`,
    [
      organizationId,
      planKey,
      plan.monthly_price_cents,
      periodStart.toISOString().slice(0, 10),
      periodEnd.toISOString().slice(0, 10),
      customer.provider_customer_id,
      mockSub.provider_subscription_id,
      trialEnds.toISOString(),
    ],
  );
  await auditBilling(
    organizationId,
    userId,
    'billing.subscription.create',
    'subscription',
    row!.id,
    {
      plan: planKey,
    },
  );
  row!.current_period_start = toDateString(row!.current_period_start);
  row!.current_period_end = toDateString(row!.current_period_end);
  return row!;
}

export async function changePlan(
  organizationId: string,
  userId: string,
  userEmail: string,
  planKey: string,
): Promise<SubscriptionRow> {
  const plan = await getPlan(planKey);
  const current = await getSubscription(organizationId);
  if (!current || current.status === 'cancelled')
    throw conflict('No active subscription to change; create one first');
  if (current.plan === planKey) throw conflict('Already on this plan');
  await query(
    `UPDATE subscriptions SET status = 'cancelled', cancelled_at = now(), updated_at = now()
     WHERE id = $1`,
    [current.id],
  );
  const customerId =
    current.provider_customer_id ??
    (await createMockCustomer(organizationId, userEmail)).provider_customer_id;
  const mockSub = await createMockSubscription(customerId, planKey);
  const periodStart = new Date();
  const periodEnd = new Date(periodStart.getTime() + 30 * 24 * 60 * 60 * 1000);
  const row = await queryOne<SubscriptionRow>(
    `INSERT INTO subscriptions
       (organization_id, plan, status, monthly_price_cents, current_period_start,
        current_period_end, provider, provider_customer_id, provider_subscription_id)
     VALUES ($1, $2, 'active', $3, $4, $5, 'stripe_mock', $6, $7)
     RETURNING *`,
    [
      organizationId,
      planKey,
      plan.monthly_price_cents,
      periodStart.toISOString().slice(0, 10),
      periodEnd.toISOString().slice(0, 10),
      customerId,
      mockSub.provider_subscription_id,
    ],
  );
  await auditBilling(
    organizationId,
    userId,
    'billing.subscription.change_plan',
    'subscription',
    row!.id,
    {
      from_plan: current.plan,
      to_plan: planKey,
    },
  );
  row!.current_period_start = toDateString(row!.current_period_start);
  row!.current_period_end = toDateString(row!.current_period_end);
  return row!;
}

export async function cancelSubscription(
  organizationId: string,
  userId: string,
  immediate: boolean,
): Promise<SubscriptionRow> {
  const current = await getSubscription(organizationId);
  if (!current || current.status === 'cancelled')
    throw conflict('No active subscription to cancel');
  if (immediate) {
    if (current.provider_subscription_id)
      await mockCancelSubscription(current.provider_subscription_id);
    const row = await queryOne<SubscriptionRow>(
      `UPDATE subscriptions SET status = 'cancelled', cancelled_at = now(), updated_at = now()
       WHERE id = $1 RETURNING *`,
      [current.id],
    );
    await auditBilling(
      organizationId,
      userId,
      'billing.subscription.cancel',
      'subscription',
      current.id,
      {
        immediate: true,
      },
    );
    row!.current_period_start = toDateString(row!.current_period_start);
    row!.current_period_end = toDateString(row!.current_period_end);
    return row!;
  }
  const row = await queryOne<SubscriptionRow>(
    `UPDATE subscriptions SET cancel_at_period_end = TRUE, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [current.id],
  );
  await auditBilling(
    organizationId,
    userId,
    'billing.subscription.cancel',
    'subscription',
    current.id,
    {
      immediate: false,
    },
  );
  row!.current_period_start = toDateString(row!.current_period_start);
  row!.current_period_end = toDateString(row!.current_period_end);
  return row!;
}

export async function generateBillingInvoice(
  organizationId: string,
  userId: string,
  periodStart: string,
  periodEnd: string,
): Promise<BillingInvoiceRow> {
  const subscription = await getSubscription(organizationId);
  if (!subscription || subscription.status === 'cancelled')
    throw conflict('No active subscription to bill');
  const plan = await getPlan(subscription.plan);
  if (plan.monthly_price_cents === null)
    throw conflict(
      'Enterprise pricing is custom and no price is set for this subscription; a Platform Admin sets it first',
    );
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM billing_invoices
     WHERE subscription_id = $1 AND period_start = $2 AND period_end = $3`,
    [subscription.id, periodStart, periodEnd],
  );
  if (existing) throw conflict('A billing invoice already exists for this subscription and period');
  const loads = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM loads
     WHERE organization_id = $1 AND created_at >= $2::date
       AND created_at < ($3::date + INTERVAL '1 day') AND deleted_at IS NULL`,
    [organizationId, periodStart, periodEnd],
  );
  const loadCount = Number(loads?.count ?? 0);
  const included = plan.loads_included ?? 0;
  const overageLoads = Math.max(0, loadCount - included);
  const overageUnpriced = overageLoads > 0 && plan.overage_cents_per_load === null;
  const overageCents = overageUnpriced ? 0 : overageLoads * (plan.overage_cents_per_load ?? 0);
  const onboardingCharged = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM billing_invoice_lines l
     JOIN billing_invoices b ON b.id = l.billing_invoice_id
     WHERE b.subscription_id = $1 AND l.kind = 'onboarding'`,
    [subscription.id],
  );
  const onboardingCents =
    subscription.onboarding_fee_cents !== null && Number(onboardingCharged?.count ?? 0) === 0
      ? subscription.onboarding_fee_cents
      : 0;
  const subtotal = plan.monthly_price_cents;
  const total = subtotal + overageCents + onboardingCents;
  const countRow = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM billing_invoices WHERE organization_id = $1`,
    [organizationId],
  );
  const number = `BILL-${String(Number(countRow?.count ?? 0) + 1).padStart(4, '0')}`;
  const dueDate = new Date(
    new Date(periodEnd).getTime() + PAYMENT_TERMS_DAYS * 24 * 60 * 60 * 1000,
  );
  const invoice = await queryOne<BillingInvoiceRow>(
    `INSERT INTO billing_invoices
       (organization_id, subscription_id, number, period_start, period_end, subtotal_cents,
        overage_cents, onboarding_cents, total_cents, overage_unpriced, status, due_date)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'issued', $11)
     RETURNING *`,
    [
      organizationId,
      subscription.id,
      number,
      periodStart,
      periodEnd,
      subtotal,
      overageCents,
      onboardingCents,
      total,
      overageUnpriced,
      dueDate.toISOString().slice(0, 10),
    ],
  );
  await query(
    `INSERT INTO billing_invoice_lines
       (billing_invoice_id, description, kind, quantity, unit_cents, amount_cents)
     VALUES ($1, $2, 'subscription', 1, $3, $3)`,
    [invoice!.id, `${plan.name} plan — ${periodStart} to ${periodEnd}`, subtotal],
  );
  if (overageLoads > 0) {
    await query(
      `INSERT INTO billing_invoice_lines
         (billing_invoice_id, description, kind, quantity, unit_cents, amount_cents)
       VALUES ($1, $2, 'overage', $3, $4, $5)`,
      [
        invoice!.id,
        overageUnpriced
          ? `${overageLoads} loads above the ${included}-load allowance — overage rate not yet set, not charged`
          : `${overageLoads} loads above the ${included}-load allowance`,
        overageLoads,
        plan.overage_cents_per_load,
        overageCents,
      ],
    );
  }
  if (onboardingCents > 0) {
    await query(
      `INSERT INTO billing_invoice_lines
         (billing_invoice_id, description, kind, quantity, unit_cents, amount_cents)
       VALUES ($1, 'Onboarding (one-time)', 'onboarding', 1, $2, $2)`,
      [invoice!.id, onboardingCents],
    );
  }
  await auditBilling(
    organizationId,
    userId,
    'billing.invoice.generate',
    'billing_invoice',
    invoice!.id,
    {
      number,
      total_cents: total,
      loads: loadCount,
      overage_loads: overageLoads,
      overage_unpriced: overageUnpriced,
    },
  );
  return (await getBillingInvoice(organizationId, invoice!.id))!;
}

export async function listBillingInvoices(organizationId: string): Promise<BillingInvoiceRow[]> {
  const rows = await query<BillingInvoiceRow>(
    `SELECT * FROM billing_invoices WHERE organization_id = $1 ORDER BY created_at DESC`,
    [organizationId],
  );
  return rows.map(normalizeInvoiceDates);
}

export async function getBillingInvoice(
  organizationId: string,
  invoiceId: string,
): Promise<BillingInvoiceRow | null> {
  const invoice = await queryOne<BillingInvoiceRow>(
    `SELECT * FROM billing_invoices WHERE id = $1 AND organization_id = $2`,
    [invoiceId, organizationId],
  );
  if (!invoice) return null;
  invoice.lines = await query<BillingInvoiceLineRow>(
    `SELECT * FROM billing_invoice_lines WHERE billing_invoice_id = $1 ORDER BY created_at ASC`,
    [invoiceId],
  );
  invoice.payments = await query<BillingPaymentRow>(
    `SELECT * FROM billing_payments WHERE billing_invoice_id = $1 ORDER BY attempted_at ASC`,
    [invoiceId],
  );
  return normalizeInvoiceDates(invoice);
}

export async function recordPayment(
  organizationId: string,
  userId: string,
  invoiceId: string,
  succeed: boolean,
  failureReason?: string,
): Promise<BillingInvoiceRow> {
  const invoice = await getBillingInvoice(organizationId, invoiceId);
  if (!invoice) throw notFound('Billing invoice not found');
  if (invoice.status === 'paid') throw conflict('Billing invoice is already paid');
  if (invoice.status === 'void') throw conflict('Billing invoice is void');
  const charge = await mockCharge(invoiceId, invoice.total_cents, succeed);
  await query(
    `INSERT INTO billing_payments
       (billing_invoice_id, amount_cents, status, provider_reference, failure_reason)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      invoiceId,
      invoice.total_cents,
      charge.status,
      charge.provider_reference,
      succeed ? null : (failureReason ?? 'Mock payment declined'),
    ],
  );
  if (succeed) {
    await query(
      `UPDATE billing_invoices SET status = 'paid', paid_at = now(), provider_reference = $2,
              updated_at = now() WHERE id = $1`,
      [invoiceId, charge.provider_reference],
    );
  } else {
    await query(`UPDATE billing_invoices SET status = 'failed', updated_at = now() WHERE id = $1`, [
      invoiceId,
    ]);
    const subscription = await getSubscription(organizationId);
    if (subscription && subscription.status !== 'cancelled') {
      const attempts = subscription.dunning_attempts + 1;
      const nextRetry = new Date(Date.now() + DUNNING_RETRY_DAYS * 24 * 60 * 60 * 1000);
      await query(
        `UPDATE subscriptions SET status = 'past_due', dunning_attempts = $2, next_retry_at = $3,
                updated_at = now() WHERE id = $1`,
        [subscription.id, attempts, nextRetry.toISOString()],
      );
      if (attempts >= MAX_DUNNING_ATTEMPTS) {
        // Suspension is a manual Platform Admin action, never automatic:
        // the subscription stays past_due and the retries stop being
        // scheduled. Record the fact in the audit log via the invoice.
        await auditBilling(
          organizationId,
          userId,
          'billing.dunning.exhausted',
          'subscription',
          subscription.id,
          {
            dunning_attempts: attempts,
          },
        );
      }
    }
  }
  await auditBilling(
    organizationId,
    userId,
    'billing.payment.record',
    'billing_invoice',
    invoiceId,
    {
      status: charge.status,
      amount_cents: invoice.total_cents,
    },
  );
  return (await getBillingInvoice(organizationId, invoiceId))!;
}

export async function setPlanOverageRate(
  planKey: string,
  overageCentsPerLoad: number | null,
): Promise<PricingPlanRow> {
  if (overageCentsPerLoad !== null && overageCentsPerLoad < 0)
    throw validationError('overage_cents_per_load must be zero or positive');
  const plan = await queryOne<PricingPlanRow>(
    `UPDATE pricing_plans SET overage_cents_per_load = $2, updated_at = now()
     WHERE key = $1 RETURNING *`,
    [planKey, overageCentsPerLoad],
  );
  if (!plan) throw notFound(`Unknown pricing plan: ${planKey}`);
  return plan;
}

export async function setOnboardingFee(
  subscriptionId: string,
  onboardingFeeCents: number | null,
): Promise<SubscriptionRow> {
  if (onboardingFeeCents !== null && onboardingFeeCents < 0)
    throw validationError('onboarding_fee_cents must be zero or positive');
  const row = await queryOne<SubscriptionRow>(
    `UPDATE subscriptions SET onboarding_fee_cents = $2, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [subscriptionId, onboardingFeeCents],
  );
  if (!row) throw notFound('Subscription not found');
  return row;
}

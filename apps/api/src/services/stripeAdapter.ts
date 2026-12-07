/**
 * Stripe adapter — MOCK ONLY (v0.9.2).
 *
 * No live provider is ever called from this module. STRIPE_MODE must
 * be 'mock' (the default); any other value throws before any work is
 * done. Real Stripe keys are Aqib-only: until he wires them, every
 * provider id is a deterministic mock id (cus_mock_…, sub_mock_…,
 * ch_mock_…) and every charge is recorded locally only. Nothing in
 * this file makes a network call.
 */
import { createHash } from 'node:crypto';
import { config } from '../config';
import { logger } from '../logger';

export interface MockCustomer {
  provider_customer_id: string;
}

export interface MockSubscription {
  provider_subscription_id: string;
}

export interface MockCharge {
  provider_reference: string;
  status: 'succeeded' | 'failed';
}

function requireMockMode(): void {
  // STRIPE_MODE is a mock-only enum in the config schema: any other
  // value fails startup before this code ever runs. This stays as a
  // belt-and-braces guard.
  if (config.STRIPE_MODE !== 'mock') {
    throw new Error(
      `STRIPE_MODE=${config.STRIPE_MODE} is not supported: live Stripe is not configured. ` +
        'Real Stripe keys are Aqib-only; set STRIPE_MODE=mock until they are wired.',
    );
  }
}

function mockId(prefix: string, seed: string): string {
  return `${prefix}_mock_${createHash('sha256').update(seed).digest('hex').slice(0, 16)}`;
}

export async function createMockCustomer(
  organizationId: string,
  email: string,
): Promise<MockCustomer> {
  requireMockMode();
  const provider_customer_id = mockId('cus', `${organizationId}:${email}`);
  logger.info(
    { organization_id: organizationId, provider_customer_id },
    'Stripe (mock): customer created — no live provider call made',
  );
  return { provider_customer_id };
}

export async function createMockSubscription(
  providerCustomerId: string,
  planKey: string,
): Promise<MockSubscription> {
  requireMockMode();
  const provider_subscription_id = mockId('sub', `${providerCustomerId}:${planKey}:${Date.now()}`);
  logger.info(
    { provider_customer_id: providerCustomerId, plan: planKey, provider_subscription_id },
    'Stripe (mock): subscription created — no live provider call made',
  );
  return { provider_subscription_id };
}

export async function mockCharge(
  billingInvoiceId: string,
  amountCents: number,
  succeed: boolean,
): Promise<MockCharge> {
  requireMockMode();
  const provider_reference = mockId('ch', `${billingInvoiceId}:${amountCents}:${succeed}`);
  logger.info(
    {
      billing_invoice_id: billingInvoiceId,
      amount_cents: amountCents,
      succeed,
      provider_reference,
    },
    'Stripe (mock): charge attempted — no live provider call made',
  );
  return { provider_reference, status: succeed ? 'succeeded' : 'failed' };
}

export async function mockCancelSubscription(providerSubscriptionId: string): Promise<void> {
  requireMockMode();
  logger.info(
    { provider_subscription_id: providerSubscriptionId },
    'Stripe (mock): subscription cancelled — no live provider call made',
  );
}

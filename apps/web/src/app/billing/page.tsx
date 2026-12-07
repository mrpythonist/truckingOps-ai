'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface Plan {
  key: string;
  name: string;
  monthly_price_cents: number | null;
  loads_included: number | null;
  email_accounts: number | null;
  features: string[];
  overage_cents_per_load: number | null;
}

interface Subscription {
  id: string;
  plan: string;
  status: string;
  monthly_price_cents: number | null;
  current_period_start: string | null;
  current_period_end: string | null;
  trial_ends_at: string | null;
  cancel_at_period_end: boolean;
  dunning_attempts: number;
  next_retry_at: string | null;
}

interface BillingInvoice {
  id: string;
  number: string;
  period_start: string;
  period_end: string;
  total_cents: number;
  overage_unpriced: boolean;
  status: string;
  due_date: string | null;
  paid_at: string | null;
}

function dollars(cents: number | null): string {
  if (cents === null) return 'Custom';
  return `$${(cents / 100).toFixed(0)}`;
}

export default function BillingPage() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [invoices, setInvoices] = useState<BillingInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [canManage, setCanManage] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState('starter');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const me = await apiFetch('/v1/auth/me', token);
      if (me.status === 401) {
        window.location.href = '/login';
        return;
      }
      const meJson = await me.json();
      const perms = meJson.user.permissions as string[];
      setCanManage(perms.includes('billing:manage'));
      const [pRes, sRes, iRes] = await Promise.all([
        apiFetch('/v1/billing/plans', token),
        apiFetch('/v1/billing/subscription', token),
        apiFetch('/v1/billing/invoices', token),
      ]);
      if (!pRes.ok || !sRes.ok || !iRes.ok) throw new Error('Request failed');
      setPlans((await pRes.json()).data as Plan[]);
      setSubscription((await sRes.json()).data as Subscription | null);
      setInvoices((await iRes.json()).data as BillingInvoice[]);
    } catch {
      setError('Could not load billing data. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function subscribe(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setNotice('');
    setError('');
    const res = await apiFetch('/v1/billing/subscription', token, {
      method: 'POST',
      body: JSON.stringify({ plan: selectedPlan }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      setError(body?.error?.message ?? 'Could not create the subscription.');
      return;
    }
    setNotice('Subscription created (mock billing — no live charge).');
    await load();
  }

  async function cancel(immediate: boolean): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setNotice('');
    setError('');
    const res = await apiFetch('/v1/billing/subscription/cancel', token, {
      method: 'POST',
      body: JSON.stringify({ immediate }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      setError(body?.error?.message ?? 'Could not cancel the subscription.');
      return;
    }
    setNotice(immediate ? 'Subscription cancelled.' : 'Subscription cancels at period end.');
    await load();
  }

  if (loading) {
    return (
      <main style={mainStyle}>
        <p>Loading billing data…</p>
      </main>
    );
  }

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Billing</h1>
        <p>
          Plans, your subscription, and your billing history. Prices are introductory hypotheses
          being validated with early customers. Billing runs on the mock provider — no live charge
          is ever made.
        </p>
        {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
        {notice ? <p style={{ color: '#0a7a2f' }}>{notice}</p> : null}
        <section>
          <h2>Plans</h2>
          <ul>
            {plans.map((p) => (
              <li key={p.key}>
                <strong>{p.name}</strong> — {dollars(p.monthly_price_cents)}
                {p.monthly_price_cents !== null ? ' / month' : ''}
                {p.loads_included !== null ? ` — ${p.loads_included} loads included` : ''}
                {p.overage_cents_per_load !== null
                  ? ` — overage $${(p.overage_cents_per_load / 100).toFixed(2)} / load`
                  : ' — overage rate not yet set'}
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h2>Your subscription</h2>
          {subscription ? (
            <div>
              <p>
                {subscription.plan} — {subscription.status}
                {subscription.monthly_price_cents !== null
                  ? ` — ${dollars(subscription.monthly_price_cents)} / month`
                  : ' — custom pricing'}
              </p>
              <p>
                Period: {subscription.current_period_start} to {subscription.current_period_end}
                {subscription.trial_ends_at
                  ? ` — trial ends ${new Date(subscription.trial_ends_at).toLocaleDateString()}`
                  : ''}
                {subscription.cancel_at_period_end ? ' — cancels at period end' : ''}
                {subscription.status === 'past_due'
                  ? ` — past due (${subscription.dunning_attempts} failed attempt(s))`
                  : ''}
              </p>
              {canManage && subscription.status !== 'cancelled' ? (
                <p>
                  <button type="button" onClick={() => void cancel(false)}>
                    Cancel at period end
                  </button>{' '}
                  <button type="button" onClick={() => void cancel(true)}>
                    Cancel immediately
                  </button>
                </p>
              ) : null}
            </div>
          ) : (
            <div>
              <p>No subscription yet.</p>
              {canManage ? (
                <form onSubmit={(e) => void subscribe(e)}>
                  <label>
                    Plan
                    <select
                      value={selectedPlan}
                      onChange={(e) => setSelectedPlan(e.target.value)}
                      style={{ display: 'block', marginTop: '0.25rem', padding: '0.5rem' }}
                    >
                      {plans.map((p) => (
                        <option key={p.key} value={p.key}>
                          {p.name} — {dollars(p.monthly_price_cents)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="submit" style={{ marginTop: '0.5rem' }}>
                    Start subscription
                  </button>
                </form>
              ) : null}
            </div>
          )}
        </section>
        <section>
          <h2>Billing history</h2>
          {invoices.length === 0 ? (
            <p>No billing invoices yet.</p>
          ) : (
            <ul>
              {invoices.map((inv) => (
                <li key={inv.id}>
                  {inv.number} — {inv.period_start} to {inv.period_end} — {dollars(inv.total_cents)}{' '}
                  — {inv.status}
                  {inv.overage_unpriced
                    ? ' — overage above the allowance was not charged (no rate set yet)'
                    : ''}
                  {inv.paid_at ? ` — paid ${new Date(inv.paid_at).toLocaleDateString()}` : ''}
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </>
  );
}

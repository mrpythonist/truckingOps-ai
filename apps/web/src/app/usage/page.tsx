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

interface MetricSummary {
  metric: string;
  quantity: number;
  unit_cost_cents: number | null;
  cost_cents: number | null;
  limit_quantity: number | null;
  alert_at_percent: number | null;
  limit_exceeded: boolean;
  approaching_limit: boolean;
}

interface UsageSummary {
  period_start: string;
  period_end: string;
  metrics: MetricSummary[];
  total_cost_cents: number | null;
  cost_known: boolean;
  unpriced_metrics: string[];
}

interface CostAlert {
  id: string;
  metric: string;
  threshold_cents: number;
  usage_cents: number;
  status: string;
  triggered_at: string | null;
}

function dollars(cents: number | null): string {
  if (cents === null) return 'not yet priced';
  return `$${(cents / 100).toFixed(2)}`;
}

export default function UsagePage() {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [alerts, setAlerts] = useState<CostAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [canManage, setCanManage] = useState(false);
  const [alertMetric, setAlertMetric] = useState('agent_execution');
  const [alertThreshold, setAlertThreshold] = useState('10000');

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
      setCanManage(perms.includes('usage:manage'));
      const now = new Date();
      const start = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      const end = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()}`;
      const [sRes, aRes] = await Promise.all([
        apiFetch(`/v1/usage/summary?period_start=${start}&period_end=${end}`, token),
        apiFetch('/v1/usage/cost-alerts', token),
      ]);
      if (!sRes.ok || !aRes.ok) throw new Error('Request failed');
      setSummary((await sRes.json()).data as UsageSummary);
      setAlerts((await aRes.json()).data as CostAlert[]);
    } catch {
      setError('Could not load usage data. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function createAlert(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setNotice('');
    setError('');
    const res = await apiFetch('/v1/usage/cost-alerts', token, {
      method: 'POST',
      body: JSON.stringify({ metric: alertMetric, threshold_cents: Number(alertThreshold) }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      setError(body?.error?.message ?? 'Could not create the alert.');
      return;
    }
    setNotice('Cost alert created.');
    await load();
  }

  async function acknowledge(id: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    await apiFetch(`/v1/usage/cost-alerts/${id}/acknowledge`, token, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    await load();
  }

  if (loading) {
    return (
      <main style={mainStyle}>
        <p>Loading usage data…</p>
      </main>
    );
  }

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Usage and costs</h1>
        <p>
          Metered usage for the current month and what it costs. A cost shown as “not yet priced”
          means the pilot has not measured a real cost for that metric yet — no cost is invented.
        </p>
        {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
        {notice ? <p style={{ color: '#0a7a2f' }}>{notice}</p> : null}
        {summary ? (
          <section>
            <h2>
              {summary.period_start} to {summary.period_end}
            </h2>
            <p>
              Total cost:{' '}
              {summary.cost_known
                ? dollars(summary.total_cost_cents)
                : `unknown — unpriced: ${summary.unpriced_metrics.join(', ')}`}
            </p>
            <ul>
              {summary.metrics.map((m) => (
                <li key={m.metric}>
                  {m.metric} — {m.quantity} used — {dollars(m.cost_cents)}
                  {m.limit_quantity !== null
                    ? ` — limit ${m.limit_quantity}${m.limit_exceeded ? ' (exceeded)' : m.approaching_limit ? ' (approaching)' : ''}`
                    : ''}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <section>
          <h2>Cost alerts</h2>
          {alerts.length === 0 ? (
            <p>No cost alerts configured.</p>
          ) : (
            <ul>
              {alerts.map((a) => (
                <li key={a.id}>
                  {a.metric} — threshold {dollars(a.threshold_cents)} — usage{' '}
                  {dollars(a.usage_cents)} — {a.status}
                  {a.status === 'triggered' && canManage ? (
                    <button
                      type="button"
                      onClick={() => void acknowledge(a.id)}
                      style={{ marginLeft: '0.5rem' }}
                    >
                      Acknowledge
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {canManage ? (
            <form onSubmit={(e) => void createAlert(e)}>
              <label>
                Metric
                <select
                  value={alertMetric}
                  onChange={(e) => setAlertMetric(e.target.value)}
                  style={{ display: 'block', marginTop: '0.25rem', padding: '0.5rem' }}
                >
                  <option value="agent_execution">agent_execution</option>
                  <option value="document_processed">document_processed</option>
                  <option value="llm_tokens">llm_tokens</option>
                  <option value="api_request">api_request</option>
                  <option value="storage_gb">storage_gb</option>
                  <option value="human_review_minutes">human_review_minutes</option>
                </select>
              </label>
              <label>
                Threshold (cents)
                <input
                  type="number"
                  min={1}
                  required
                  value={alertThreshold}
                  onChange={(e) => setAlertThreshold(e.target.value)}
                  style={{ display: 'block', marginTop: '0.25rem', padding: '0.5rem' }}
                />
              </label>
              <button type="submit" style={{ marginTop: '0.5rem' }}>
                Create cost alert
              </button>
            </form>
          ) : null}
        </section>
      </main>
    </>
  );
}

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

interface TenantRow {
  id: string;
  name: string;
  status: string;
  onboarding_status: string;
  users: number;
  open_tickets: number;
  subscription_plan: string | null;
  subscription_status: string | null;
  created_at: string;
}

interface ExecutionRow {
  id: string;
  organization_name: string;
  workflow_key: string;
  status: string;
  error: string | null;
  created_at: string;
}

interface TicketRow {
  id: string;
  organization_name: string;
  subject: string;
  status: string;
  priority: string;
  created_at: string;
}

export default function AdminPage() {
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [executions, setExecutions] = useState<ExecutionRow[]>([]);
  const [tickets, setTickets] = useState<TicketRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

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
      if (!meJson.user.is_platform_admin) {
        setIsAdmin(false);
        return;
      }
      setIsAdmin(true);
      const [tRes, eRes, kRes] = await Promise.all([
        apiFetch('/v1/admin/tenants?per_page=10', token),
        apiFetch('/v1/admin/executions?status=failed&per_page=10', token),
        apiFetch('/v1/admin/support-tickets?status=open&per_page=10', token),
      ]);
      if (!tRes.ok || !eRes.ok || !kRes.ok) throw new Error('Request failed');
      setTenants((await tRes.json()).data as TenantRow[]);
      setExecutions((await eRes.json()).data as ExecutionRow[]);
      setTickets((await kRes.json()).data as TicketRow[]);
    } catch {
      setError('Could not load the operations console. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <p style={mainStyle}>Loading operations console…</p>;
  if (isAdmin === false)
    return (
      <main style={mainStyle}>
        <PortalNav />
        <h1>Operations Console</h1>
        <p>This console is for Platform Admins only.</p>
      </main>
    );

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Operations Console</h1>
      <p>Internal view across all tenants. Every read and write here is audited.</p>
      {error && <p style={{ color: '#a00' }}>{error}</p>}

      <h2>Tenants</h2>
      {tenants.length === 0 ? (
        <p>No tenants yet.</p>
      ) : (
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Name</th>
              <th style={{ textAlign: 'left' }}>Status</th>
              <th style={{ textAlign: 'left' }}>Onboarding</th>
              <th style={{ textAlign: 'left' }}>Users</th>
              <th style={{ textAlign: 'left' }}>Open tickets</th>
              <th style={{ textAlign: 'left' }}>Plan</th>
            </tr>
          </thead>
          <tbody>
            {tenants.map((t) => (
              <tr key={t.id}>
                <td>
                  <a href={`/admin/tenants/${t.id}`}>{t.name}</a>
                </td>
                <td>{t.status}</td>
                <td>{t.onboarding_status}</td>
                <td>{t.users}</td>
                <td>{t.open_tickets}</td>
                <td>{t.subscription_plan ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Failed executions</h2>
      {executions.length === 0 ? (
        <p>No failed executions.</p>
      ) : (
        <ul>
          {executions.map((e) => (
            <li key={e.id}>
              {e.organization_name} — {e.workflow_key} ({e.status}){e.error ? `: ${e.error}` : ''} ·{' '}
              {new Date(e.created_at).toLocaleString()}
            </li>
          ))}
        </ul>
      )}

      <h2>Open support tickets</h2>
      {tickets.length === 0 ? (
        <p>No open tickets.</p>
      ) : (
        <ul>
          {tickets.map((t) => (
            <li key={t.id}>
              <a href={`/admin/tickets/${t.id}`}>{t.subject}</a> — {t.organization_name} (
              {t.priority})
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

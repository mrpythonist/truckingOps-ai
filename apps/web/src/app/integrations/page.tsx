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

interface IntegrationRow {
  id: string;
  provider: string;
  status: string;
  last_sync_at: string | null;
  last_error: string | null;
}

interface HealthRow {
  provider: string;
  status: string;
  connected: boolean;
  token_expires_at: string | null;
  token_expired: boolean;
  last_sync_at: string | null;
  last_error: string | null;
  messages_total: number;
  messages_unprocessed: number;
  last_sync_run: {
    status: string;
    messages_fetched: number;
    messages_new: number;
    duplicates_skipped: number;
    error: string | null;
    started_at: string;
  } | null;
}

interface MessageRow {
  id: string;
  provider: string;
  from_address: string;
  subject: string;
  received_at: string | null;
  classification: string;
  classification_confidence: number | null;
  status: string;
}

interface QboConnection {
  status: string;
  realm_id: string | null;
  company_name: string | null;
  token_expires_at: string | null;
  last_error: string | null;
}

interface SyncRunRow {
  id: string;
  status: string;
  invoices_attempted: number;
  invoices_synced: number;
  invoices_failed: number;
  error: string | null;
  started_at: string;
}

const PROVIDERS = ['gmail', 'outlook'] as const;

export default function IntegrationsPage() {
  const [integrations, setIntegrations] = useState<IntegrationRow[]>([]);
  const [health, setHealth] = useState<Record<string, HealthRow>>({});
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [provider, setProvider] = useState<string>('gmail');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [qbo, setQbo] = useState<QboConnection | null>(null);
  const [qboRuns, setQboRuns] = useState<SyncRunRow[]>([]);

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const listRes = await apiFetch('/v1/integrations', token);
      if (listRes.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!listRes.ok) throw new Error('Request failed');
      const rows = (await listRes.json()).data as IntegrationRow[];
      setIntegrations(rows);
      const healthMap: Record<string, HealthRow> = {};
      for (const row of rows) {
        const h = await apiFetch(`/v1/integrations/${row.provider}/health`, token);
        if (h.ok) healthMap[row.provider] = (await h.json()).data as HealthRow;
      }
      setHealth(healthMap);
      const msgRes = await apiFetch(`/v1/integrations/${provider}/messages`, token);
      if (msgRes.ok) setMessages((await msgRes.json()).data as MessageRow[]);
      const qboRes = await apiFetch('/v1/accounting/quickbooks', token);
      if (qboRes.ok) setQbo((await qboRes.json()).data as QboConnection);
      if (qboRes.ok) {
        const runsRes = await apiFetch('/v1/accounting/quickbooks/sync-runs', token);
        if (runsRes.ok) setQboRuns((await runsRes.json()).data as SyncRunRow[]);
      }
    } catch {
      setError('Could not load integrations. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [provider]);

  useEffect(() => {
    void load();
  }, [load]);

  async function connect(p: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setNotice('');
    const res = await apiFetch(`/v1/integrations/${p}/authorize`, token, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setNotice(
        body?.error?.message ??
          'Could not start the connection. The provider may not be configured yet.',
      );
      return;
    }
    const data = (await res.json()).data as { authorization_url: string };
    window.location.href = data.authorization_url;
  }

  async function sync(p: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/integrations/${p}/sync`, token, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (res.ok) {
      setNotice('Sync finished. The message list below is updated.');
      await load();
    } else {
      setNotice('Sync failed. See the health panel for the error.');
    }
  }

  async function connectQbo(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setNotice('');
    const res = await apiFetch('/v1/accounting/quickbooks/authorize', token, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setNotice(body?.error?.message ?? 'QuickBooks is not configured yet.');
      return;
    }
    const data = (await res.json()).data as { authorization_url: string };
    window.location.href = data.authorization_url;
  }

  async function disconnectQbo(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch('/v1/accounting/quickbooks/disconnect', token, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (res.ok) {
      setNotice('QuickBooks disconnected. Stored tokens were deleted.');
      await load();
    } else {
      setNotice('Disconnect failed.');
    }
  }

  if (loading) return <p style={mainStyle}>Loading integrations…</p>;

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Email Integrations</h1>
      <p>
        Connect the mailbox where brokers send rate confirmations. The load-intake agent reads that
        mail, extracts the load, and drafts it for human approval. No live account is connected
        until you authorize one below; connecting a Gmail account requires Google verification of
        the app first.
      </p>
      {error && <p style={{ color: '#b91c1c' }}>{error}</p>}
      {notice && <p>{notice}</p>}
      {PROVIDERS.map((p) => {
        const row = integrations.find((i) => i.provider === p);
        const h = row ? health[p] : undefined;
        return (
          <section
            key={p}
            style={{ border: '1px solid #ddd', padding: '1rem', marginBottom: '1rem' }}
          >
            <h2>{p === 'gmail' ? 'Gmail' : 'Microsoft Outlook'}</h2>
            <p>
              Status: <strong>{row?.status ?? 'not connected'}</strong>
              {h?.token_expired ? ' — stored token expired, reconnect to refresh it' : ''}
              {h && h.messages_total > 0
                ? ` — ${h.messages_total} messages synced, ${h.messages_unprocessed} unprocessed`
                : ''}
            </p>
            {h?.last_error && <p style={{ color: '#b91c1c' }}>Last error: {h.last_error}</p>}
            {h?.last_sync_run && (
              <p>
                Last sync: {h.last_sync_run.status} — {h.last_sync_run.messages_new} new,{' '}
                {h.last_sync_run.duplicates_skipped} duplicates skipped,{' '}
                {new Date(h.last_sync_run.started_at).toLocaleString()}
              </p>
            )}
            <p>
              <button type="button" onClick={() => void connect(p)}>
                {row ? 'Reconnect' : 'Connect'}
              </button>{' '}
              {row && (
                <button type="button" onClick={() => void sync(p)}>
                  Sync now
                </button>
              )}{' '}
              <button type="button" onClick={() => setProvider(p)}>
                Show messages
              </button>
            </p>
          </section>
        );
      })}
      <section style={{ border: '1px solid #ddd', padding: '1rem', marginBottom: '1rem' }}>
        <h2>QuickBooks Online</h2>
        <p>
          Approved invoices sync into the connected QuickBooks company when a submission is
          approved. No live account is connected until you authorize one; the sandbox is the default
          until a production app is set up.
        </p>
        <p>
          Status: <strong>{qbo?.status ?? 'not connected'}</strong>
          {qbo?.realm_id ? ` — company ${qbo.realm_id}` : ''}
          {qbo?.token_expires_at
            ? ` — token expires ${new Date(qbo.token_expires_at).toLocaleString()}`
            : ''}
        </p>
        {qbo?.last_error && <p style={{ color: '#b91c1c' }}>Last error: {qbo.last_error}</p>}
        <p>
          <button type="button" onClick={() => void connectQbo()}>
            {qbo ? 'Reconnect' : 'Connect'}
          </button>{' '}
          {qbo && (
            <button type="button" onClick={() => void disconnectQbo()}>
              Disconnect
            </button>
          )}
        </p>
        {qboRuns.length > 0 && (
          <>
            <h3>Recent sync runs</h3>
            <ul>
              {qboRuns.slice(0, 5).map((r) => (
                <li key={r.id}>
                  {r.status} — {r.invoices_synced}/{r.invoices_attempted} synced
                  {r.invoices_failed > 0 ? `, ${r.invoices_failed} failed` : ''}
                  {r.error ? ` — ${r.error}` : ''} ({new Date(r.started_at).toLocaleString()})
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <h2>Synced messages — {provider}</h2>
      {messages.length === 0 ? (
        <p>
          No messages synced yet. Connect an account and sync, or use the mock provider in
          development.
        </p>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>From</th>
              <th style={{ textAlign: 'left' }}>Subject</th>
              <th style={{ textAlign: 'left' }}>Classification</th>
              <th style={{ textAlign: 'left' }}>Status</th>
              <th style={{ textAlign: 'left' }}>Received</th>
            </tr>
          </thead>
          <tbody>
            {messages.map((m) => (
              <tr key={m.id}>
                <td>{m.from_address}</td>
                <td>{m.subject}</td>
                <td>
                  {m.classification}
                  {m.classification_confidence != null ? ` (${m.classification_confidence})` : ''}
                </td>
                <td>{m.status}</td>
                <td>{m.received_at ? new Date(m.received_at).toLocaleString() : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}

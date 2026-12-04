'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { apiFetch } from '../../../../lib/api';
import { PortalNav } from '../../../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface TenantDetail {
  id: string;
  name: string;
  legal_name: string | null;
  mc_number: string | null;
  dot_number: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  onboarding_status: string;
  created_at: string;
  subscription_plan: string | null;
  subscription_status: string | null;
  monthly_price_cents: number | null;
  users: {
    id: string;
    email: string;
    first_name: string | null;
    last_name: string | null;
    role: string;
    totp_enabled: boolean;
  }[];
  usage: { metric: string; total: string }[];
  executions: { total: string; failed: string; completed: string };
}

interface NoteRow {
  id: string;
  author_email: string | null;
  title: string;
  body: string;
  created_at: string;
}

export default function AdminTenantPage() {
  const params = useParams();
  const id = params.id as string;
  const [tenant, setTenant] = useState<TenantDetail | null>(null);
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState('');
  const [onboarding, setOnboarding] = useState('');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');

  const load = useCallback(async () => {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) {
      window.location.href = '/login';
      return;
    }
    try {
      const [tRes, nRes] = await Promise.all([
        apiFetch(`/v1/admin/tenants/${id}`, token),
        apiFetch(`/v1/admin/tenants/${id}/notes`, token),
      ]);
      if (tRes.status === 401 || nRes.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (tRes.status === 404) {
        setError('Tenant not found.');
        return;
      }
      if (!tRes.ok || !nRes.ok) throw new Error('Request failed');
      const data = (await tRes.json()).data as TenantDetail;
      setTenant(data);
      setStatus(data.status);
      setOnboarding(data.onboarding_status);
      setNotes((await nRes.json()).data as NoteRow[]);
    } catch {
      setError('Could not load the tenant. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveStatus(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/admin/tenants/${id}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ status, onboarding_status: onboarding }),
    });
    const json = await res.json();
    if (!res.ok) {
      setMessage(json.error?.message ?? 'Could not save.');
      return;
    }
    setMessage('Tenant updated. The change was audited.');
    await load();
  }

  async function addNote(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/admin/tenants/${id}/notes`, token, {
      method: 'POST',
      body: JSON.stringify({ title: noteTitle, body: noteBody }),
    });
    if (!res.ok) {
      setMessage('Could not add the note.');
      return;
    }
    setNoteTitle('');
    setNoteBody('');
    setMessage('Note added.');
    await load();
  }

  if (loading) return <p style={mainStyle}>Loading tenant…</p>;
  if (error || !tenant)
    return (
      <main style={mainStyle}>
        <PortalNav />
        <p style={{ color: '#a00' }}>{error || 'Tenant not found.'}</p>
      </main>
    );

  return (
    <main style={mainStyle}>
      <PortalNav />
      <p>
        <a href="/admin">← Operations Console</a>
      </p>
      <h1>{tenant.name}</h1>
      <p>
        {tenant.legal_name ?? ''} · MC {tenant.mc_number ?? '—'} · DOT {tenant.dot_number ?? '—'}
      </p>
      <p>
        {tenant.email ?? ''} {tenant.phone ?? ''} · Since{' '}
        {new Date(tenant.created_at).toLocaleString()}
      </p>
      <p>
        Subscription: {tenant.subscription_plan ?? 'none'} ({tenant.subscription_status ?? '—'})
        {tenant.monthly_price_cents != null
          ? ` · $${(tenant.monthly_price_cents / 100).toFixed(2)}/mo`
          : ''}
      </p>
      <p>
        Executions: {tenant.executions.total} total, {tenant.executions.completed} completed,{' '}
        {tenant.executions.failed} failed.
      </p>
      <p>
        Usage:{' '}
        {tenant.usage.length === 0
          ? 'none recorded yet'
          : tenant.usage.map((u) => `${u.metric}: ${u.total}`).join(', ')}
      </p>

      <h2>Status</h2>
      <p>
        <label>
          Account status:{' '}
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="active">active</option>
            <option value="suspended">suspended</option>
            <option value="cancelled">cancelled</option>
          </select>
        </label>{' '}
        <label>
          Onboarding:{' '}
          <select value={onboarding} onChange={(e) => setOnboarding(e.target.value)}>
            <option value="pending">pending</option>
            <option value="in_progress">in_progress</option>
            <option value="complete">complete</option>
          </select>
        </label>{' '}
        <button type="button" onClick={() => void saveStatus()}>
          Save
        </button>
      </p>

      <h2>Users ({tenant.users.length})</h2>
      <ul>
        {tenant.users.map((u) => (
          <li key={u.id}>
            {u.first_name ?? ''} {u.last_name ?? ''} ({u.email}) — {u.role}
            {u.totp_enabled ? ' · MFA on' : ' · MFA off'}
          </li>
        ))}
      </ul>

      <h2>Internal notes</h2>
      {notes.length === 0 ? (
        <p>No notes yet.</p>
      ) : (
        <ul>
          {notes.map((n) => (
            <li key={n.id}>
              <strong>{n.title}</strong> — {n.body}
              <div style={{ color: '#666' }}>
                {n.author_email ?? 'unknown'} · {new Date(n.created_at).toLocaleString()}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p>
        <input
          type="text"
          placeholder="Note title"
          value={noteTitle}
          onChange={(e) => setNoteTitle(e.target.value)}
        />
      </p>
      <p>
        <textarea
          placeholder="Note"
          value={noteBody}
          onChange={(e) => setNoteBody(e.target.value)}
          rows={3}
          cols={60}
        />
      </p>
      <p>
        <button type="button" onClick={() => void addNote()}>
          Add note
        </button>
      </p>
      {message && <p>{message}</p>}
    </main>
  );
}

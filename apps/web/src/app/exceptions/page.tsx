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

interface ExceptionRow {
  id: string;
  type: string;
  severity: string;
  status: string;
  title: string;
  assigned_to: string | null;
  created_at: string;
}

interface AssignableUser {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  role: string;
}

export default function ExceptionsPage() {
  const [rows, setRows] = useState<ExceptionRow[]>([]);
  const [users, setUsers] = useState<AssignableUser[]>([]);
  const [statusFilter, setStatusFilter] = useState('open');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [canManage, setCanManage] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [note, setNote] = useState<Record<string, string>>({});
  const [assignee, setAssignee] = useState<Record<string, string>>({});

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
      setCanManage(perms.includes('exceptions:manage'));
      setIsOwner(perms.includes('organization:manage'));
      const res = await apiFetch(
        `/v1/exceptions${statusFilter ? `?status=${statusFilter}` : ''}`,
        token,
      );
      if (!res.ok) throw new Error('Request failed');
      setRows((await res.json()).data as ExceptionRow[]);
      if (perms.includes('exceptions:manage')) {
        const uRes = await apiFetch('/v1/users/assignable', token);
        if (uRes.ok) setUsers((await uRes.json()).data as AssignableUser[]);
      }
    } catch {
      setError('Could not load exceptions. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(id: string, action: 'assign' | 'resolve' | 'dismiss'): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const body =
      action === 'assign'
        ? { user_id: assignee[id] }
        : action === 'resolve'
          ? { note: note[id] ?? '' }
          : { reason: note[id] ?? '' };
    if (action === 'assign' && !body.user_id) {
      setError('Choose a user to assign this exception to.');
      return;
    }
    if (
      (action === 'resolve' || action === 'dismiss') &&
      !(body as { note?: string; reason?: string }).note &&
      !(body as { note?: string; reason?: string }).reason
    ) {
      setError('Write a note before resolving or dismissing.');
      return;
    }
    const res = await apiFetch(`/v1/exceptions/${id}/${action}`, token, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? `Could not ${action} this exception.`);
      return;
    }
    setError('');
    await load();
  }

  if (loading)
    return (
      <>
        <PortalNav />
        <main style={mainStyle}>
          <p>Loading…</p>
        </main>
      </>
    );

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Exceptions</h1>
        <p>
          Exceptions are problems an agent could not resolve on its own: missing fields, rate
          mismatches, missing documents, overdue invoices, compliance flags. Assign one to a person,
          resolve it with a note, or dismiss it (Owners only).
        </p>
        {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
        <label style={{ display: 'block', marginBottom: '0.75rem' }}>
          Status filter
          <select
            style={{
              border: '1px solid #999',
              borderRadius: 6,
              display: 'block',
              marginTop: '0.25rem',
              padding: '0.5rem',
            }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">All</option>
            <option value="open">Open</option>
            <option value="in_review">In review</option>
            <option value="resolved">Resolved</option>
            <option value="dismissed">Dismissed</option>
          </select>
        </label>
        {rows.length === 0 ? (
          <p>No exceptions with this status. Exceptions appear here when an agent raises one.</p>
        ) : (
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr>
                <th
                  style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}
                >
                  Title
                </th>
                <th
                  style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}
                >
                  Type
                </th>
                <th
                  style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}
                >
                  Severity
                </th>
                <th
                  style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}
                >
                  Status
                </th>
                <th
                  style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}
                >
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>{r.title}</td>
                  <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>{r.type}</td>
                  <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                    {r.severity}
                  </td>
                  <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>{r.status}</td>
                  <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                    {canManage && (r.status === 'open' || r.status === 'in_review') ? (
                      <span style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                        <span>
                          <select
                            value={assignee[r.id] ?? ''}
                            onChange={(e) => setAssignee((p) => ({ ...p, [r.id]: e.target.value }))}
                          >
                            <option value="">Assign to…</option>
                            {users.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.first_name} {u.last_name} ({u.role})
                              </option>
                            ))}
                          </select>{' '}
                          <button type="button" onClick={() => void act(r.id, 'assign')}>
                            Assign
                          </button>
                        </span>
                        <span>
                          <input
                            placeholder="Resolution note"
                            value={note[r.id] ?? ''}
                            onChange={(e) => setNote((p) => ({ ...p, [r.id]: e.target.value }))}
                          />{' '}
                          <button type="button" onClick={() => void act(r.id, 'resolve')}>
                            Resolve
                          </button>{' '}
                          {isOwner ? (
                            <button type="button" onClick={() => void act(r.id, 'dismiss')}>
                              Dismiss
                            </button>
                          ) : null}
                        </span>
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </main>
    </>
  );
}

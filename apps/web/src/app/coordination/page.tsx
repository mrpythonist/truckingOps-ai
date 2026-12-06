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

interface AgentTaskRow {
  id: string;
  agent: string;
  subject_type: string;
  dedupe_key: string;
  status: string;
  created_at: string;
}

interface HandoffRow {
  id: string;
  from_agent: string;
  to_agent: string;
  subject_type: string;
  status: string;
  created_at: string;
}

interface ExceptionRouteRow {
  id: string;
  exception_type: string;
  role_name: string | null;
  user_email: string | null;
  is_default: boolean;
}

export default function CoordinationPage() {
  const [tasks, setTasks] = useState<AgentTaskRow[]>([]);
  const [handoffs, setHandoffs] = useState<HandoffRow[]>([]);
  const [routes, setRoutes] = useState<ExceptionRouteRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [canManage, setCanManage] = useState(false);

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
      setCanManage(perms.includes('coordination:manage'));
      const [tRes, hRes, rRes] = await Promise.all([
        apiFetch('/v1/coordination/tasks?status=pending', token),
        apiFetch('/v1/coordination/handoffs?status=pending', token),
        apiFetch('/v1/coordination/exception-routes', token),
      ]);
      if (!tRes.ok || !hRes.ok || !rRes.ok) throw new Error('Request failed');
      setTasks((await tRes.json()).data as AgentTaskRow[]);
      setHandoffs((await hRes.json()).data as HandoffRow[]);
      setRoutes((await rRes.json()).data as ExceptionRouteRow[]);
    } catch {
      setError('Could not load coordination data. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function claimTask(id: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    try {
      const res = await apiFetch(`/v1/coordination/tasks/${id}/claim`, token, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error('Request failed');
      await load();
    } catch {
      setError('Claim failed — the task may already be claimed.');
    }
  }

  async function acceptHandoff(id: string): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    try {
      const res = await apiFetch(`/v1/coordination/handoffs/${id}/accept`, token, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error('Request failed');
      await load();
    } catch {
      setError('Accept failed.');
    }
  }

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Agent Coordination</h1>
      <p style={{ color: '#555' }}>
        Shared workflow state, handoffs between agents, deduplicated tasks, and exception routes. A
        task created twice with the same dedupe key is one task, not two; a claim is won by exactly
        one claimer.
      </p>
      {error && <p style={{ color: 'red' }}>{error}</p>}
      {loading ? (
        <p>Loading…</p>
      ) : (
        <>
          <h2>Pending tasks</h2>
          {tasks.length === 0 ? (
            <p>No pending agent tasks.</p>
          ) : (
            <ul>
              {tasks.map((t) => (
                <li key={t.id}>
                  {t.agent} — {t.subject_type} — {t.dedupe_key} ({t.status})
                  {canManage && t.status === 'pending' && (
                    <>
                      {' '}
                      <button type="button" onClick={() => void claimTask(t.id)}>
                        Claim
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <h2>Pending handoffs</h2>
          {handoffs.length === 0 ? (
            <p>No pending handoffs.</p>
          ) : (
            <ul>
              {handoffs.map((h) => (
                <li key={h.id}>
                  {h.from_agent} → {h.to_agent} — {h.subject_type} ({h.status})
                  {canManage && h.status === 'pending' && (
                    <>
                      {' '}
                      <button type="button" onClick={() => void acceptHandoff(h.id)}>
                        Accept
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <h2>Exception routes</h2>
          {routes.length === 0 ? (
            <p>No exception routes configured.</p>
          ) : (
            <ul>
              {routes.map((r) => (
                <li key={r.id}>
                  {r.exception_type} → {r.user_email ?? r.role_name ?? '—'}
                  {r.is_default ? ' (default)' : ''}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </main>
  );
}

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

interface ComplianceTaskRow {
  id: string;
  kind: string;
  title: string;
  status: string;
  subject_type: string;
  due_date: string | null;
  owner_id: string | null;
  owner_email: string | null;
  created_at: string;
}

interface ComplianceEvaluationRow {
  id: string;
  flags: unknown[];
  tasks_created: number;
  tasks_existing: number;
  drivers_checked: number;
  trucks_checked: number;
  trailers_checked: number;
  created_at: string;
}

export default function CompliancePage() {
  const [tasks, setTasks] = useState<ComplianceTaskRow[]>([]);
  const [evaluations, setEvaluations] = useState<ComplianceEvaluationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [canManage, setCanManage] = useState(false);
  const [evaluating, setEvaluating] = useState(false);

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
      setCanManage(perms.includes('compliance:manage'));
      const [tRes, eRes] = await Promise.all([
        apiFetch('/v1/compliance/tasks?status=open', token),
        apiFetch('/v1/compliance/evaluations', token),
      ]);
      if (!tRes.ok || !eRes.ok) throw new Error('Request failed');
      setTasks((await tRes.json()).data as ComplianceTaskRow[]);
      setEvaluations((await eRes.json()).data as ComplianceEvaluationRow[]);
    } catch {
      setError('Could not load compliance data. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function runEvaluation(): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    setEvaluating(true);
    setNotice('');
    try {
      const res = await apiFetch('/v1/compliance/evaluate', token, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error('Request failed');
      const json = await res.json();
      const ev = json.data as ComplianceEvaluationRow;
      setNotice(
        `Evaluation complete: ${ev.flags.length} flag(s), ${ev.tasks_created} task(s) created, ${ev.tasks_existing} already open.`,
      );
      await load();
    } catch {
      setError('Evaluation failed.');
    } finally {
      setEvaluating(false);
    }
  }

  async function moveTask(id: string, action: 'start' | 'complete' | 'dismiss'): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    try {
      const res = await apiFetch(`/v1/compliance/tasks/${id}/${action}`, token, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error('Request failed');
      await load();
    } catch {
      setError('That action failed.');
    }
  }

  return (
    <main style={mainStyle}>
      <PortalNav />
      <h1>Compliance</h1>
      <p style={{ color: '#555' }}>
        Flags are reminders only. They are not a compliance verdict or certification; a named human
        owner reviews and closes each one.
      </p>
      {error && <p style={{ color: 'red' }}>{error}</p>}
      {notice && <p style={{ color: 'green' }}>{notice}</p>}
      {canManage && (
        <button
          type="button"
          onClick={() => void runEvaluation()}
          disabled={evaluating}
          style={{ marginBottom: '1rem' }}
        >
          {evaluating ? 'Evaluating…' : 'Run evaluation'}
        </button>
      )}
      {loading ? (
        <p>Loading…</p>
      ) : (
        <>
          <h2>Open tasks</h2>
          {tasks.length === 0 ? (
            <p>No open compliance tasks.</p>
          ) : (
            <table style={{ borderCollapse: 'collapse', width: '100%' }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>Task</th>
                  <th style={{ textAlign: 'left' }}>Kind</th>
                  <th style={{ textAlign: 'left' }}>Subject</th>
                  <th style={{ textAlign: 'left' }}>Due</th>
                  <th style={{ textAlign: 'left' }}>Owner</th>
                  <th style={{ textAlign: 'left' }}>Status</th>
                  <th style={{ textAlign: 'left' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id}>
                    <td>{t.title}</td>
                    <td>{t.kind}</td>
                    <td>{t.subject_type}</td>
                    <td>{t.due_date ?? '—'}</td>
                    <td>{t.owner_email ?? '—'}</td>
                    <td>{t.status}</td>
                    <td>
                      {canManage && t.status === 'open' && (
                        <button type="button" onClick={() => void moveTask(t.id, 'start')}>
                          Start
                        </button>
                      )}{' '}
                      {canManage && t.status === 'in_progress' && (
                        <button type="button" onClick={() => void moveTask(t.id, 'complete')}>
                          Complete
                        </button>
                      )}{' '}
                      {canManage && t.status !== 'done' && t.status !== 'dismissed' && (
                        <button type="button" onClick={() => void moveTask(t.id, 'dismiss')}>
                          Dismiss
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <h2>Recent evaluations</h2>
          {evaluations.length === 0 ? (
            <p>No evaluations yet.</p>
          ) : (
            <ul>
              {evaluations.slice(0, 10).map((e) => (
                <li key={e.id}>
                  {new Date(e.created_at).toLocaleString()} — {e.flags.length} flag(s),{' '}
                  {e.drivers_checked} driver(s), {e.trucks_checked} truck(s), {e.trailers_checked}{' '}
                  trailer(s) checked, {e.tasks_created} task(s) created
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </main>
  );
}

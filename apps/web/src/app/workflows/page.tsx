'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '../../lib/api';
import { PortalNav } from '../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

const inputStyle: React.CSSProperties = {
  border: '1px solid #999',
  borderRadius: 6,
  display: 'block',
  marginTop: '0.25rem',
  padding: '0.5rem',
  width: '100%',
};

interface WorkflowDef {
  id: string;
  key: string;
  name: string;
  description: string | null;
  executions: string;
}

interface Execution {
  id: string;
  workflow_id: string;
  status: string;
  started_at: string | null;
  ended_at: string | null;
  error: string | null;
  created_at: string;
}

interface Schedule {
  id: string;
  workflow_key: string;
  workflow_name: string;
  cron: string;
  enabled: boolean;
  next_run_at: string | null;
}

export default function WorkflowsPage() {
  const [defs, setDefs] = useState<WorkflowDef[]>([]);
  const [executions, setExecutions] = useState<Execution[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [canManage, setCanManage] = useState(false);
  const [cron, setCron] = useState('0 6 * * 1-5');
  const [scheduleWorkflow, setScheduleWorkflow] = useState('load_intake');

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
      setCanManage((meJson.user.permissions as string[]).includes('workflows:manage'));
      const [dRes, eRes, sRes] = await Promise.all([
        apiFetch('/v1/workflows', token),
        apiFetch(`/v1/workflow-executions${statusFilter ? `?status=${statusFilter}` : ''}`, token),
        apiFetch('/v1/workflow-schedules', token),
      ]);
      if (!dRes.ok || !eRes.ok || !sRes.ok) throw new Error('Request failed');
      setDefs((await dRes.json()).data as WorkflowDef[]);
      setExecutions((await eRes.json()).data as Execution[]);
      setSchedules((await sRes.json()).data as Schedule[]);
    } catch {
      setError('Could not load workflows. The API may be down.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function createSchedule(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch('/v1/workflow-schedules', token, {
      method: 'POST',
      body: JSON.stringify({ workflow_key: scheduleWorkflow, cron }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not create this schedule.');
      return;
    }
    setError('');
    await load();
  }

  async function toggleSchedule(s: Schedule): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/workflow-schedules/${s.id}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: !s.enabled }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? 'Could not change this schedule.');
      return;
    }
    await load();
  }

  const workflowName = (id: string): string => defs.find((d) => d.id === id)?.name ?? id;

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
        <h1>Workflows</h1>
        {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
        <h2>Definitions</h2>
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              <th style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}>
                Workflow
              </th>
              <th style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}>
                What it does
              </th>
              <th style={{ borderBottom: '1px solid #ccc', padding: '0.5rem', textAlign: 'left' }}>
                Executions
              </th>
            </tr>
          </thead>
          <tbody>
            {defs.map((d) => (
              <tr key={d.key}>
                <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>{d.name}</td>
                <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                  {d.description}
                </td>
                <td style={{ borderBottom: '1px solid #eee', padding: '0.5rem' }}>
                  {d.executions}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <h2>Executions</h2>
        <label style={{ display: 'block', marginBottom: '0.75rem' }}>
          Status filter
          <select
            style={inputStyle}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">All</option>
            <option value="running">Running</option>
            <option value="awaiting_approval">Awaiting approval</option>
            <option value="completed">Completed</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
            <option value="exception">Exception</option>
          </select>
        </label>
        {executions.length === 0 ? (
          <p>
            No workflow executions yet. Executions appear here once an agent runs (Phase 3) or a
            failed execution is retried.
          </p>
        ) : (
          <ul>
            {executions.map((x) => (
              <li key={x.id}>
                <Link href={`/workflows/executions/${x.id}`}>{workflowName(x.workflow_id)}</Link> —{' '}
                {x.status}
                {x.error ? ` — ${x.error}` : ''} ({new Date(x.created_at).toLocaleString()})
              </li>
            ))}
          </ul>
        )}

        <h2>Schedules</h2>
        {schedules.length === 0 ? (
          <p>No schedules yet.</p>
        ) : (
          <ul>
            {schedules.map((s) => (
              <li key={s.id}>
                {s.workflow_name} — <code>{s.cron}</code> — {s.enabled ? 'enabled' : 'disabled'}
                {s.next_run_at
                  ? ` — next run ${new Date(s.next_run_at).toLocaleString()}`
                  : ' — next run not scheduled yet (timed execution arrives with the Phase 3 agent runtime)'}
                {canManage ? (
                  <>
                    {' '}
                    <button type="button" onClick={() => void toggleSchedule(s)}>
                      {s.enabled ? 'Disable' : 'Enable'}
                    </button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canManage ? (
          <form onSubmit={createSchedule}>
            <h3>Add a schedule</h3>
            <label style={{ display: 'block', marginBottom: '0.75rem' }}>
              Workflow
              <select
                style={inputStyle}
                value={scheduleWorkflow}
                onChange={(e) => setScheduleWorkflow(e.target.value)}
              >
                {defs.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'block', marginBottom: '0.75rem' }}>
              Cron (minute hour day month weekday)
              <input
                style={inputStyle}
                value={cron}
                onChange={(e) => setCron(e.target.value)}
                required
              />
            </label>
            <button
              type="submit"
              style={{
                background: '#1a56db',
                border: 0,
                borderRadius: 6,
                color: '#fff',
                cursor: 'pointer',
                padding: '0.75rem 1.25rem',
              }}
            >
              Add schedule
            </button>
            <p>
              <small>
                Schedules are stored and validated. Timed execution is not wired yet: no run will
                start from a schedule until the Phase 3 agent runtime ships.
              </small>
            </p>
          </form>
        ) : null}
      </main>
    </>
  );
}

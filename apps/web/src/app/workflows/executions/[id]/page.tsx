'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '../../../../lib/api';
import { PortalNav } from '../../../../components/PortalNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 1100,
  padding: '0 1rem',
};

interface Execution {
  id: string;
  workflow_id: string;
  status: string;
  error: string | null;
  started_at: string | null;
  ended_at: string | null;
  created_at: string;
}

export default function WorkflowExecutionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [execution, setExecution] = useState<Execution | null>(null);
  const [agentExecutions, setAgentExecutions] = useState<Array<Record<string, unknown>>>([]);
  const [approvals, setApprovals] = useState<Array<Record<string, unknown>>>([]);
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
      setCanManage((meJson.user.permissions as string[]).includes('workflows:manage'));
      const res = await apiFetch(`/v1/workflow-executions/${id}`, token);
      if (res.status === 404) throw new Error('Workflow execution not found.');
      if (!res.ok) throw new Error('Request failed');
      const json = await res.json();
      setExecution(json.execution as Execution);
      setAgentExecutions(json.agent_executions as Array<Record<string, unknown>>);
      setApprovals(json.approvals as Array<Record<string, unknown>>);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this execution.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(action: 'cancel' | 'retry'): Promise<void> {
    const token = sessionStorage.getItem('truckingops_access_token');
    if (!token) return;
    const res = await apiFetch(`/v1/workflow-executions/${id}/${action}`, token, {
      method: 'POST',
      body: '{}',
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      setError(j?.error?.message ?? `Could not ${action} this execution.`);
      return;
    }
    if (action === 'retry') {
      const json = await res.json();
      window.location.href = `/workflows/executions/${json.execution.id as string}`;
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
  if (error && !execution)
    return (
      <>
        <PortalNav />
        <main style={mainStyle}>
          <p>{error}</p>
        </main>
      </>
    );
  if (!execution)
    return (
      <>
        <PortalNav />
        <main style={mainStyle}>
          <p>Execution not found.</p>
        </main>
      </>
    );

  return (
    <>
      <PortalNav />
      <main style={mainStyle}>
        <h1>Workflow execution</h1>
        <p>
          <Link href="/workflows">Back to workflows</Link>
        </p>
        <dl>
          <div style={{ display: 'flex', gap: '1rem', padding: '0.25rem 0' }}>
            <dt style={{ fontWeight: 700, width: 160 }}>Status</dt>
            <dd style={{ margin: 0 }}>{execution.status}</dd>
          </div>
          <div style={{ display: 'flex', gap: '1rem', padding: '0.25rem 0' }}>
            <dt style={{ fontWeight: 700, width: 160 }}>Started</dt>
            <dd style={{ margin: 0 }}>
              {execution.started_at ? new Date(execution.started_at).toLocaleString() : '—'}
            </dd>
          </div>
          <div style={{ display: 'flex', gap: '1rem', padding: '0.25rem 0' }}>
            <dt style={{ fontWeight: 700, width: 160 }}>Ended</dt>
            <dd style={{ margin: 0 }}>
              {execution.ended_at ? new Date(execution.ended_at).toLocaleString() : '—'}
            </dd>
          </div>
          {execution.error ? (
            <div style={{ display: 'flex', gap: '1rem', padding: '0.25rem 0' }}>
              <dt style={{ fontWeight: 700, width: 160 }}>Error</dt>
              <dd style={{ margin: 0 }}>{execution.error}</dd>
            </div>
          ) : null}
        </dl>
        {error ? <p style={{ color: '#b00020' }}>{error}</p> : null}
        {canManage ? (
          <p>
            {(execution.status === 'running' || execution.status === 'awaiting_approval') && (
              <button type="button" onClick={() => void act('cancel')}>
                Cancel execution
              </button>
            )}{' '}
            {(execution.status === 'failed' || execution.status === 'exception') && (
              <button type="button" onClick={() => void act('retry')}>
                Retry execution
              </button>
            )}
          </p>
        ) : null}
        <h2>Agent executions</h2>
        {agentExecutions.length === 0 ? (
          <p>No agent executions recorded for this run yet.</p>
        ) : (
          <ul>
            {agentExecutions.map((a) => (
              <li key={String(a.id)}>
                {String(a.agent_key)} — {String(a.status)}
                {a.error ? ` — ${String(a.error)}` : ''}
              </li>
            ))}
          </ul>
        )}
        <h2>Approvals</h2>
        {approvals.length === 0 ? (
          <p>No approvals linked to this run.</p>
        ) : (
          <ul>
            {approvals.map((a) => (
              <li key={String(a.id)}>
                <Link href={`/approvals`}>{String(a.subject_type)}</Link> — {String(a.status)}
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
